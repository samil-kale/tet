import * as assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { Notification } from "electron";
import { LINUX, MAC, WINDOWS } from "../../src/shared/platform";
import type { Notice } from "../../src/shared/types/app";
import { projectRef } from "../../src/shared/types/project";
import { PLATFORM } from "../../src/main/util/host-platform";
import { shellSingleQuote } from "../../src/main/util/generated-file";
import { fetchHttpsImage, imageDataUrl } from "../../src/main/util/image-response";
import { KeepAwake, RELEASE_GRACE_MS } from "../../src/main/util/keep-awake";
import { showDesktopNotification, startNotifications } from "../../src/main/util/notifications";
import { onDisk, openInside, relativeInside, removeInside } from "../../src/main/util/path-inside";
import { sameSet } from "../../src/main/util/same-set";
import { killProcessTree, resolveCommand, runProcess } from "../../src/main/util/process";
import { eventually, forkedUtilities, forkUtilitiesInProcess, processAlive, tempDir, withEnv } from "../helpers";
import { isExecutableFile, isOpenableUrl } from "../../src/main/util/shell-open";
import { utilityClient } from "../../src/main/util/utility-client";
import { serving, type UtilityResponse } from "../../src/main/util/utility-host";
import { directoryMissing } from "../../src/main/util/watch-dir";

/** util/: spawning, quoting, paths, what the shell may open, a module served to another process. */

describe("a directory removed outside TET", () => {
  it("detects an absent folder and a parent replaced by a file", () => {
    const root = tempDir("tet-directory-");
    assert.equal(directoryMissing(root), false);
    const folder = path.join(root, "repository");
    assert.equal(directoryMissing(folder), true);
    fs.writeFileSync(folder, "a file");
    assert.equal(directoryMissing(folder), true);
    assert.equal(directoryMissing(path.join(folder, "repository")), true);
  });

  it("keeps a directory when the filesystem cannot answer", (t) => {
    const nodeFs = createRequire(__filename)("node:fs") as typeof fs;
    for (const code of ["EACCES", "EPERM", "EIO"]) {
      const stat = t.mock.method(nodeFs, "statSync", () => {
        throw Object.assign(new Error("The directory cannot be read"), { code });
      });
      assert.equal(directoryMissing("repository"), false);
      stat.mock.restore();
    }
  });
});

describe("resolveCommand", () => {
  /** Runs `program` as TET spawns it: resolved, no shell. */
  const runResolved = (program: string, args: string[], cwd: string) => {
    const resolved = resolveCommand(program, args);
    return spawnSync(resolved.command, resolved.args, {
      encoding: "utf8",
      windowsHide: true,
      windowsVerbatimArguments: resolved.windowsVerbatimArguments,
      cwd,
    });
  };

  it("spawns a native executable directly and routes a shim through cmd.exe", { skip: !PLATFORM.spawnsThroughCmd && "win32 only" }, () => {
    assert.deepEqual(resolveCommand("C:\\tools\\run.exe", ["-v"]), { command: "C:\\tools\\run.exe", args: ["-v"] });
    assert.deepEqual(resolveCommand("C:\\tools\\run.cmd", ["-v"]), {
      command: "cmd.exe",
      args: ["/d", "/s", "/c", '"C:\\tools\\run.cmd ^"-v^""'],
      windowsVerbatimArguments: true,
    });
  });

  it("hands every character to a shim literally, through cmd.exe", { skip: !PLATFORM.spawnsThroughCmd && "win32 only" }, () => {
    // A global npm shim's shape (cmd-shim), in a folder whose name cmd.exe would otherwise split and
    // group; node by its path, where cmd-shim looks beside the shim or on PATH.
    const dir = tempDir("tet shim (x)-");
    const script = path.join(dir, "argv.js");
    fs.writeFileSync(script, "process.stdout.write(JSON.stringify(process.argv.slice(2)));");
    const shim = path.join(dir, "echo-args.cmd");
    fs.writeFileSync(
      shim,
      "@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n" +
        `SET "_prog=${process.execPath}"\r\n` +
        'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\argv.js" %*\r\n',
    );
    const args = [
      // A quote cmd.exe sees as closing, then an operator: the shim's `%*` parses the line again.
      // First, since an argument with an odd count of quotes (`a\"b`) would hide what follows.
      'a"&echo INJECTED&"b',
      'a">out.txt"',
      '{"k": 1}',
      "%VAR%",
      "plain",
      "",
      "a b",
      "a&b",
      "a>b",
      "a|b",
      "%PATH%",
      "a^b",
      'say "hi"',
      "(x)",
      "!x!",
      "C:\\dir\\",
      'a\\"b',
      "x;y,z",
      "ä€",
      // Runs of backslashes before a quote and at the end, each one halved by the C runtime.
      "C:\\out\\\\",
      'a\\\\"b',
      "x\\\\\\",
      'a\\\\\\"b',
    ];
    // The shim by its path, and by a bare name found on PATH, with its extension or without.
    withEnv({ PATH: `${dir}${path.delimiter}${process.env.PATH}` }, () => {
      for (const program of [shim, "echo-args", "echo-args.cmd"]) {
        const run = runResolved(program, args, dir);
        assert.deepEqual(JSON.parse(run.stdout), args, `${program}: ${run.stdout} ${run.stderr}`);
      }
    });
    assert.deepEqual(fs.readdirSync(dir).sort(), ["argv.js", "echo-args.cmd"], "nothing redirected into a file");
  });

  it("hands a batch file reading its own arguments each one once escaped", { skip: !PLATFORM.spawnsThroughCmd && "win32 only" }, () => {
    // Maven's `mvn.cmd` shape: `%~1` compared in an `if`, where a second escape's carets are a
    // syntax error.
    const dir = tempDir("tet batch (x)-");
    const script = path.join(dir, "argv.js");
    fs.writeFileSync(script, "process.stdout.write(JSON.stringify(process.argv.slice(2)));");
    const batch = path.join(dir, "mvn.cmd");
    fs.writeFileSync(
      batch,
      '@ECHO off\r\nIF "%~1" == "-f" (SET "kind=file") ELSE (SET "kind=other")\r\n' + `"${process.execPath}" "${script}" %kind% %*\r\n`,
    );
    for (const [args, kind] of [
      [["process-classes", "exec:java", "a b"], "other"],
      [["-f", "pom.xml"], "file"],
    ] as const) {
      const run = runResolved(batch, [...args], dir);
      assert.equal(run.status, 0, `${run.stdout} ${run.stderr}`);
      assert.deepEqual(JSON.parse(run.stdout), [kind, ...args]);
    }
  });

  it("finds a native executable named by its path without an extension", { skip: !PLATFORM.spawnsThroughCmd && "win32 only" }, () => {
    const dir = tempDir("tet-native-");
    fs.writeFileSync(path.join(dir, "build.exe"), "");
    assert.deepEqual(resolveCommand(path.join(dir, "build"), ["-v"]), { command: path.join(dir, "build.exe"), args: ["-v"] });
  });

  it("kills the program behind a shim along with its cmd.exe", { skip: !PLATFORM.killsWithTaskkill && "win32 only" }, async () => {
    const dir = tempDir("tet-kill-");
    const pidFile = path.join(dir, "pid");
    const script = path.join(dir, "wait.js");
    fs.writeFileSync(script, `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`);
    const shim = path.join(dir, "wait.cmd");
    fs.writeFileSync(shim, `@ECHO off\r\n"${process.execPath}" "${script}" %*\r\n`);
    const resolved = resolveCommand(shim, []);
    const child = spawn(resolved.command, resolved.args, {
      windowsHide: true,
      windowsVerbatimArguments: resolved.windowsVerbatimArguments,
      stdio: "ignore",
    });
    await eventually("the program started", () => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8") !== "", 10_000);
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    killProcessTree(child);
    await eventually("the program behind the shim exited", () => !processAlive(pid), 10_000);
  });

  it("takes a name's first folder on PATH, its extension second", { skip: !PLATFORM.spawnsThroughCmd && "win32 only" }, () => {
    // A shim put in front of an installed program: cmd.exe resolves per folder, every PATHEXT
    // extension before the next folder, so the earlier .cmd runs and not the later .exe.
    const dir = tempDir("tet-path-");
    const [first, second] = [path.join(dir, "first"), path.join(dir, "second")];
    fs.mkdirSync(first);
    fs.mkdirSync(second);
    fs.writeFileSync(path.join(first, "tool.cmd"), "@ECHO off\r\n");
    fs.writeFileSync(path.join(second, "tool.exe"), "");
    withEnv({ PATH: [first, second].join(path.delimiter) }, () => {
      assert.equal(resolveCommand("tool", []).command, "cmd.exe", "the .cmd in the first folder");
    });
    withEnv({ PATH: [second, first].join(path.delimiter) }, () => {
      assert.equal(resolveCommand("tool", []).command, path.join(second, "tool.exe"), "the .exe where its folder comes first");
    });
  });

  it("changes nothing elsewhere", { skip: PLATFORM.spawnsThroughCmd && "not win32" }, () => {
    assert.deepEqual(resolveCommand("npm", ["-v"]), { command: "npm", args: ["-v"] });
  });
});

describe("the quoting helpers", () => {
  it("make any value one literal word in their shell", () => {
    assert.equal(shellSingleQuote("it's $HOME"), `'it'\\''s $HOME'`);
  });

  it("double every quote PowerShell ends a single-quoted path at, typographic ones too", () => {
    assert.equal(WINDOWS.shellQuotePath("C:\\a\\O'Brien’s ‘x’ ‚y‛.txt"), "'C:\\a\\O''Brien’’s ‘‘x’’ ‚‚y‛‛.txt'");
    assert.equal(WINDOWS.shellQuotePath("C:\\a\\plain.txt"), "C:\\a\\plain.txt");
  });
});

describe("an external terminal", () => {
  it("is Windows Terminal on win32, PowerShell calling the program", () => {
    // `;` would end Windows Terminal's tab.
    assert.deepEqual(WINDOWS.externalTerminals("C:\\a;b", "C:\\Program Files\\claude.exe", ["--resume", "abc"], {}, undefined), [
      {
        command: "wt.exe",
        args: ["-d", "C:\\a\\;b", "powershell.exe", "-NoExit", "-Command", "& 'C:\\Program Files\\claude.exe' --resume abc"],
      },
    ]);
  });

  it("is Terminal.app on macOS, the folder and the line in one AppleScript string", () => {
    const [terminal] = MAC.externalTerminals("/my repo", "/opt/my agent/pi", ["--session", "abc"], {}, undefined);
    assert.equal(terminal.command, "osascript");
    assert.equal(terminal.args[1], `tell application "Terminal" to do script "cd '/my repo' && '/opt/my agent/pi' --session abc"`);
  });

  it("is the user's $TERMINAL first on Linux, keeping the shell once the line ends", () => {
    const [first] = LINUX.externalTerminals("/repo", "/opt/my agent/pi", ["--session", "abc"], { TERMINAL: "kitty" }, undefined);
    assert.deepEqual(first, { command: "kitty", args: ["-e", "sh", "-c", `'/opt/my agent/pi' --session abc; exec "\${SHELL:-sh}"`] });
    assert.equal(LINUX.externalTerminals("/repo", "pi", [], {}, undefined)[0].command, "x-terminal-emulator");
  });

  it("sets the variables from a setup file it reads and removes before the program, never in the line", () => {
    // A plain word among them: PowerShell would run it as a command unless quoted.
    const variables = { PLAIN: "mxwell", SPACED: "a b", QUOTE: "it's" };
    assert.equal(WINDOWS.terminalSetup(variables), "$env:PLAIN = 'mxwell'\n$env:SPACED = 'a b'\n$env:QUOTE = 'it''s'\n");
    assert.equal(LINUX.terminalSetup(variables), "export PLAIN=mxwell\nexport SPACED='a b'\nexport QUOTE='it'\\''s'\n");
    assert.equal(
      WINDOWS.externalTerminals("C:\\a", "claude", [], {}, "C:\\t\\setup")[0].args[5],
      "Invoke-Expression (Get-Content -Raw -LiteralPath 'C:\\t\\setup')\\; Remove-Item -LiteralPath 'C:\\t\\setup'\\; & claude",
    );
    assert.equal(
      MAC.externalTerminals("/r", "claude", [], {}, "/t/setup")[0].args[1],
      `tell application "Terminal" to do script "cd /r && . /t/setup && rm -f /t/setup && claude"`,
    );
    assert.equal(
      LINUX.externalTerminals("/r", "claude", [], {}, "/t/setup")[1].args[3],
      `. /t/setup; rm -f /t/setup; claude; exec "\${SHELL:-sh}"`,
    );
  });
});

describe("a path inside a root", () => {
  const root = path.join(os.tmpdir(), "tet-root");

  it("is answered relative to the root", () => {
    assert.equal(relativeInside(root, path.join(root, "src", "a.ts")), path.join("src", "a.ts"));
  });

  it("counts a name that only starts with two dots as inside", () => {
    assert.equal(relativeInside(root, path.join(root, "..env")), "..env");
  });

  it("leaves out the root itself, its parent and its siblings", () => {
    assert.equal(relativeInside(root, root), undefined);
    assert.equal(relativeInside(root, path.dirname(root)), undefined);
    assert.equal(relativeInside(root, path.join(path.dirname(root), "other", "a.ts")), undefined);
  });
});

describe("a file opened or removed only inside a root", () => {
  /** A root holding `a.txt` and a link (a junction on win32, where a file symlink needs developer
   *  mode) to a folder outside holding `secret.txt`. */
  function linkedRoot(): { root: string; outside: string } {
    const root = tempDir("tet-inside-");
    const outside = tempDir("tet-outside-");
    fs.writeFileSync(path.join(root, "a.txt"), "inside");
    fs.writeFileSync(path.join(outside, "secret.txt"), "host");
    fs.symlinkSync(outside, path.join(root, "leak"), "junction");
    return { root, outside };
  }

  it("opens a file inside", async () => {
    const { root } = linkedRoot();
    const handle = await openInside(root, path.join(root, "a.txt"), "r");
    try {
      assert.equal(await handle.readFile("utf8"), "inside");
    } finally {
      await handle.close();
    }
  });

  it("refuses a file reached through a link out of the root, before writing to it", async () => {
    const { root, outside } = linkedRoot();
    await assert.rejects(
      openInside(root, path.join(root, "leak", "secret.txt"), fs.constants.O_WRONLY | fs.constants.O_APPEND),
      /leads outside/,
    );
    await assert.rejects(openInside(root, path.join(root, "leak"), "r"), /leads outside/, "a folder is no file");
    assert.equal(fs.readFileSync(path.join(outside, "secret.txt"), "utf8"), "host");
  });

  it("creates nothing through a linked folder", async () => {
    const { root, outside } = linkedRoot();
    await assert.rejects(openInside(root, path.join(root, "leak", "new.txt"), "wx"), /leads outside/);
    assert.deepEqual(fs.readdirSync(outside), ["secret.txt"]);
  });

  it("removes inside, refuses through a link and resolves where the folder is gone", async () => {
    const { root, outside } = linkedRoot();
    await removeInside(root, path.join(root, "a.txt"));
    assert.equal(fs.existsSync(path.join(root, "a.txt")), false);
    await assert.rejects(removeInside(root, path.join(root, "leak", "secret.txt")), /leads outside/);
    assert.equal(fs.existsSync(path.join(outside, "secret.txt")), true);
    await removeInside(root, path.join(root, "gone", "a.txt"));
  });
});

describe("what a ctrl-click hands the OS", () => {
  it("opens web and mail links only", () => {
    for (const url of ["https://example.com/a?b=c", "http://localhost:3000", "mailto:someone@example.com"]) {
      assert.equal(isOpenableUrl(url), true, url);
    }
    for (const url of ["file:///C:/Windows/System32/calc.exe", "ms-msdt://x", "vscode://file/a", "javascript://%0aalert(1)", "not a url"]) {
      assert.equal(isOpenableUrl(url), false, url);
    }
  });

  it("counts a program by its extension on Windows, and by its executable bit elsewhere", () => {
    for (const name of ["setup.EXE", "run.bat", "run.cmd", "a.ps1", "a.vbs", "a.js", "a.msi", "a.lnk"]) {
      assert.equal(isExecutableFile(path.join("dir", name), 0o644, WINDOWS), true, name);
    }
    assert.equal(isExecutableFile("notes.txt", 0o755, WINDOWS), false, "Windows has no executable bit");
    assert.equal(isExecutableFile("build", 0o755, LINUX), true);
    assert.equal(isExecutableFile("build.sh", 0o644, LINUX), true);
    assert.equal(isExecutableFile("app.desktop", 0o644, LINUX), true);
    assert.equal(isExecutableFile("run.command", 0o644, MAC), true);
    assert.equal(isExecutableFile("notes.txt", 0o644, MAC), false);
  });
});

describe("a path in on-disk spelling", () => {
  it("is the folder's real path where it exists", () => {
    const dir = tempDir("tet-on-disk-");
    assert.equal(onDisk(dir), fs.realpathSync.native(dir));
  });

  it("keeps the part that does not exist yet as given, under its existing folder's real path", () => {
    const dir = tempDir("tet-on-disk-");
    assert.equal(onDisk(path.join(dir, "not", "yet")), path.join(fs.realpathSync.native(dir), "not", "yet"));
  });

  it("takes a relative path from the working folder", () => {
    assert.equal(onDisk("."), fs.realpathSync.native(process.cwd()));
  });
});

describe("two lists as sets", () => {
  it("are the same in any order", () => {
    assert.equal(sameSet(["a", "b"], ["b", "a"]), true);
  });

  it("differ by a member or by how many there are", () => {
    assert.equal(sameSet(["a", "b"], ["a", "c"]), false);
    assert.equal(sameSet(["a"], ["a", "a"]), false);
  });
});

describe("a module served to another process", () => {
  /** `module` served as its host would, each answer awaited by its request's id. */
  const serve = (module: object) => {
    const waiting = new Map<number, (response: UtilityResponse) => void>();
    const handle = serving(module, (response) => waiting.get(response.id)?.(response));
    return {
      handle,
      answer: (id: number) => new Promise<UtilityResponse>((resolve) => waiting.set(id, resolve)),
    };
  };

  it("answers a call with what its function returns, and a throw with its message", async () => {
    const { handle, answer } = serve({ add: (a: number, b: number) => a + b, fail: () => Promise.reject(new Error("no")) });
    const answers = [answer(1), answer(2), answer(3)];
    handle({ id: 1, method: "add", args: [1, 2] });
    handle({ id: 2, method: "fail", args: [] });
    handle({ id: 3, method: "missing", args: [] });
    assert.deepEqual(await answers[0], { id: 1, value: 3 });
    assert.deepEqual(await answers[1], { id: 2, error: "no" });
    assert.equal(typeof (await answers[2]).error, "string");
  });

  it("hands the function a signal where the caller's stood, fired by an abort, and still answers", async () => {
    const { handle, answer } = serve({
      wait: (label: string, signal: AbortSignal) =>
        new Promise((resolve) => signal.addEventListener("abort", () => resolve(`${label} aborted`))),
    });
    const answered = answer(7);
    handle({ id: 7, method: "wait", args: ["search", undefined], signalAt: 1 });
    handle({ id: 7, abort: true });
    assert.deepEqual(await answered, { id: 7, value: "search aborted" });
  });

  it("tells the client what a module made with an emitter posts, and of an exit nobody asked for", async () => {
    forkUtilitiesInProcess({
      "events-host.js": (emit: (event: unknown) => void) => ({
        ping: (label: string) => {
          emit({ pong: label });
          return label.length;
        },
        hang: () => new Promise(() => undefined),
      }),
    });
    const events: unknown[] = [];
    const exits: number[] = [];
    const client = utilityClient<{ ping(label: string): number; hang(): Promise<never> }, unknown>("events", {
      onEvent: (event) => events.push(event),
      onExit: (code) => exits.push(code),
    });
    assert.equal(await client.api.ping("one"), 3);
    assert.deepEqual(events, [{ pong: "one" }]);
    const hanging = client.api.hang();
    forkedUtilities[forkedUtilities.length - 1].exit(9);
    await assert.rejects(hanging, /exit code 9/);
    assert.deepEqual(exits, [9]);
    // A stop is asked for: no exit is told, and the next call starts a fresh process.
    assert.equal(await client.api.ping("two"), 3);
    client.stop();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(exits, [9]);
  });
});

describe("a desktop notification", () => {
  it("brings the window and its tab forward when clicked, found while TET already runs", () => {
    const revealed: boolean[] = [];
    const shown: unknown[] = [];
    startNotifications({
      installed: false,
      revealWindow: () => revealed.push(true),
      attractAttention: () => undefined,
      showTab: (target) => {
        shown.push(target);
        return true;
      },
      sessionIdOf: () => undefined,
      recordNotice: () => undefined,
    });
    const target = { ref: projectRef("p1"), tabId: "tab-1" };
    showDesktopNotification("a desktop notification clicked", "", target);
    // electron-stub.js's fake tracks every instance made, an event emitter as the real one is.
    const made = (Notification as unknown as { instances: { emit(event: string): void }[] }).instances;
    made[made.length - 1].emit("click");
    assert.equal(revealed.length, 1);
    assert.deepEqual(shown, [target]);
  });

  it("is listed once in the notification center, with its tab, unless it repeats", () => {
    const recorded: Notice[] = [];
    startNotifications({
      installed: false,
      revealWindow: () => undefined,
      attractAttention: () => undefined,
      showTab: () => true,
      sessionIdOf: () => undefined,
      recordNotice: (notice) => recorded.push(notice),
    });
    const target = { ref: projectRef("p1"), tabId: "tab-2" };
    showDesktopNotification("a desktop notification listed", "body", target, "finished");
    showDesktopNotification("a desktop notification listed", "body", target, "finished");
    assert.deepEqual(recorded, [
      {
        severity: "info",
        title: "a desktop notification listed",
        message: "body",
        toast: false,
        target,
        mark: "finished",
        agentId: undefined,
      },
    ]);
  });
});

describe("keeping the computer awake", () => {
  /** A KeepAwake over holds that only say what was done with them. */
  function keepAwake(wanted: () => boolean) {
    const calls: string[] = [];
    let holds = 0;
    const keeper = new KeepAwake(wanted, () => {
      holds += 1;
      const id = holds;
      calls.push(`hold ${id}`);
      return { release: () => calls.push(`release ${id}`) };
    });
    return { keeper, calls };
  }

  it("holds once while a tab works, and lets go a while after the last turn ended", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { keeper, calls } = keepAwake(() => true);
    keeper.settingChanged();
    assert.deepEqual(calls, [], "nothing works yet");
    keeper.setWorking(true);
    keeper.setWorking(true);
    assert.deepEqual(calls, ["hold 1"]);
    keeper.setWorking(false);
    t.mock.timers.tick(RELEASE_GRACE_MS - 1);
    keeper.setWorking(true);
    keeper.setWorking(false);
    t.mock.timers.tick(RELEASE_GRACE_MS - 1);
    assert.deepEqual(calls, ["hold 1"], "a turn within the grace keeps the hold");
    t.mock.timers.tick(1);
    assert.deepEqual(calls, ["hold 1", "release 1"]);
  });

  it("lets go at once when switched off, and holds again once switched on while a tab works", () => {
    let wanted = true;
    const { keeper, calls } = keepAwake(() => wanted);
    keeper.setWorking(true);
    wanted = false;
    keeper.settingChanged();
    assert.deepEqual(calls, ["hold 1", "release 1"]);
    keeper.setWorking(true);
    assert.equal(calls.length, 2, "nothing held switched off");
    wanted = true;
    keeper.settingChanged();
    assert.deepEqual(calls.slice(2), ["hold 2"]);
  });

  it(
    "holds through the platform's program until the process it waits on ends",
    { skip: PLATFORM.sleepHoldCommand(process.pid) === undefined && "Electron's blocker holds here", timeout: 60_000 },
    async () => {
      const waitedOn = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      try {
        const command = PLATFORM.sleepHoldCommand(waitedOn.pid ?? 0);
        assert.ok(command);
        // Its line says it holds; only then does the process it waits on end.
        const held = await runProcess(command.executable, command.args, { timeoutMs: 30_000, onData: () => waitedOn.kill() });
        assert.equal(held.code, 0, held.stderr);
        assert.equal(held.stdout.trim(), "held");
      } finally {
        waitedOn.kill();
      }
    },
  );
});

/**
 * A Markdown preview's images are fetched in main so the page's CSP keeps them off the network.
 * A followed redirect is a fetch of its own, so each hop is checked like the first.
 */
describe("a Markdown preview's image fetch", () => {
  /** Answers the chain in `hops`, then "200 ok"; records what was asked for. */
  const server = (hops: Record<string, string>) => {
    const asked: string[] = [];
    const fetchFn = (url: string): Promise<Response> => {
      asked.push(url);
      const location = hops[url];
      return Promise.resolve(
        location === undefined
          ? new Response("image bytes", { status: 200, headers: { "content-type": "image/png" } })
          : new Response(null, { status: 302, headers: { location } }),
      );
    };
    return { asked, fetchFn };
  };

  it("follows an https redirect chain to the image", async () => {
    const { asked, fetchFn } = server({
      "https://a.example/badge.svg": "https://b.example/real.png",
    });
    const response = await fetchHttpsImage("https://a.example/badge.svg", fetchFn);
    assert.equal(response?.status, 200);
    assert.deepEqual(asked, ["https://a.example/badge.svg", "https://b.example/real.png"]);
  });

  it("resolves a relative location against the hop that sent it", async () => {
    const { asked, fetchFn } = server({ "https://a.example/x/badge.svg": "../y/real.png" });
    assert.equal((await fetchHttpsImage("https://a.example/x/badge.svg", fetchFn))?.status, 200);
    assert.deepEqual(asked, ["https://a.example/x/badge.svg", "https://a.example/y/real.png"]);
  });

  it("sends the headers with the first hop alone", async () => {
    const seen: (Record<string, string> | undefined)[] = [];
    const response = await fetchHttpsImage(
      "https://github.com/user-attachments/assets/1",
      (_url, init) => {
        seen.push(init.headers);
        return Promise.resolve(
          seen.length === 1
            ? new Response(null, { status: 302, headers: { location: "https://storage.example/1?signed" } })
            : new Response("image"),
        );
      },
      { Authorization: "Bearer token" },
    );
    assert.equal(response?.status, 200);
    assert.deepEqual(seen, [{ Authorization: "Bearer token" }, undefined]);
  });

  it("stops where a redirect leaves https, without sending that request", async () => {
    // What the fetch-in-main was meant to prevent: a README's image reaching the machine's network,
    // the disk, or the page's own scheme.
    const targets = [
      "http://192.168.1.1/admin",
      "http://localhost:9200/_cat",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,<script>x</script>",
      // No URL at all — neither followed nor thrown out of the handler.
      "http://[",
      "//",
    ];
    for (const target of targets) {
      const { asked, fetchFn } = server({ "https://a.example/badge.svg": target });
      assert.equal(await fetchHttpsImage("https://a.example/badge.svg", fetchFn), undefined, target);
      assert.deepEqual(asked, ["https://a.example/badge.svg"], `${target} was never requested`);
    }
  });

  it("refuses a first hop that is not https, without sending anything", async () => {
    for (const url of ["http://a.example/x.png", "file:///x.png", "not a url"]) {
      const { asked, fetchFn } = server({});
      assert.equal(await fetchHttpsImage(url, fetchFn), undefined, url);
      assert.deepEqual(asked, [], url);
    }
  });

  it("gives up on a redirect loop", async () => {
    const { asked, fetchFn } = server({
      "https://a.example/1": "https://a.example/2",
      "https://a.example/2": "https://a.example/1",
    });
    assert.equal(await fetchHttpsImage("https://a.example/1", fetchFn), undefined);
    assert.ok(asked.length <= 7, `stopped after ${asked.length} hops`);
  });
});

describe("imageDataUrl", () => {
  const PNG = Buffer.from("89504e470d0a1a0a0000", "hex");
  const answer = (body: BodyInit, type?: string, status = 200): Response => {
    const response = new Response(body, { status });
    response.headers.delete("content-type");
    if (type !== undefined) {
      response.headers.set("content-type", type);
    }
    return response;
  };
  const CAP = 1024;

  it("keeps the type a response states", async () => {
    assert.equal(
      await imageDataUrl(answer(PNG, "image/svg+xml; charset=utf-8"), CAP),
      `data:image/svg+xml;base64,${PNG.toString("base64")}`,
    );
  });

  it("tells an unlabeled image by its bytes", async () => {
    const png = `data:image/png;base64,${PNG.toString("base64")}`;
    assert.equal(await imageDataUrl(answer(PNG, "application/octet-stream"), CAP), png);
    assert.equal(await imageDataUrl(answer(PNG, "binary/octet-stream"), CAP), png);
    assert.equal(await imageDataUrl(answer(PNG), CAP), png);
    const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]);
    assert.ok((await imageDataUrl(answer(webp, "application/octet-stream"), CAP))?.startsWith("data:image/webp;base64,"));
  });

  it("refuses what is no image, however it starts or is labeled", async () => {
    assert.equal(await imageDataUrl(answer("<svg></svg>", "application/octet-stream"), CAP), null);
    assert.equal(await imageDataUrl(answer(PNG, "text/html"), CAP), null);
    assert.equal(await imageDataUrl(answer(PNG, "application/octet-stream", 404), CAP), null);
    assert.equal(await imageDataUrl(answer(Buffer.alloc(CAP + 1), "application/octet-stream"), CAP), null);
  });
});
