import * as assert from "node:assert/strict";
import childProcess, { spawn, spawnSync } from "node:child_process";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough, type Readable } from "node:stream";
import { after, afterEach } from "node:test";
import { Worker } from "node:worker_threads";
import { safeStorage, utilityProcess } from "electron";
import { PLATFORM } from "../../src/main/util/host-platform";
import { findControlPort } from "../../src/main/ctl/ctl-port";
import { tabControlToken } from "../../src/main/terminals/ctl-token";
import * as gitModule from "../../src/main/git/git";
import * as explorerReadModule from "../../src/main/git/explorer-read";
import { serving, type EmittingModule, type UtilityMessage, type UtilityOutput } from "../../src/main/util/utility-host";
import { UNCAUGHT_MARKER } from "../../src/main/uncaught";
import { CONTROL_ENV } from "../../src/shared/ctl";
import { HOST_SIDE } from "../../src/shared/ctl-side";
import type { GitLogin } from "../../src/shared/types/git";

/**
 * Stands in for the OS's encryption (electron-stub.js's `safeStorage`): "sealed:" is the cipher,
 * and anything else was sealed under another keychain, which decrypting throws on as the real
 * thing does. `available` false is a machine with no keyring.
 */
export function fakeSafeStorage(available = true): void {
  Object.assign(safeStorage, {
    isAsyncEncryptionAvailable: () => Promise.resolve(available),
    encryptStringAsync: (text: string) => Promise.resolve(Buffer.from(`sealed:${text}`)),
    decryptStringAsync: (buffer: Buffer) => {
      const text = buffer.toString();
      if (!text.startsWith("sealed:")) {
        return Promise.reject(new Error("Error while decrypting the ciphertext provided to safeStorage.decryptStringAsync."));
      }
      return Promise.resolve({ shouldReEncrypt: false, result: text.slice("sealed:".length) });
    },
  });
}

/** Stands in for the renderer's `localStorage`, answering the map it keeps its items in. */
export function fakeLocalStorage(): Map<string, string> {
  const storage = new Map<string, string>();
  setGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
  });
  return storage;
}

/** Stands in for the renderer's `window`, which its code reads off the global object. */
export function fakeWindow(fake: object): void {
  setGlobal("window", fake);
}

function setGlobal(name: string, value: unknown): void {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

/**
 * Puts the globals `names` (`fakeLocalStorage`, `fakeWindow`) back to what they are now after each
 * test of the describe, or of the file, it is called in: gone where there was none.
 */
export function keepGlobals(...names: string[]): void {
  const before = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  afterEach(() => {
    for (const [name, descriptor] of before) {
      if (descriptor) {
        Object.defineProperty(globalThis, name, descriptor);
      } else {
        Reflect.deleteProperty(globalThis, name);
      }
    }
  });
}

/** Whether a process is still there. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const tempDirs: string[] = [];

/**
 * A new folder in the OS's temp folder, named after `prefix` and removed once the test file is
 * done: a test run must leave nothing behind there. Each test file runs in a process of its own,
 * so this root hook runs once per file, after all its tests.
 */
export function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // On win32 a process may still hold a file; what is left stays in the temp folder.
    }
  }
});

/**
 * A stand-in for the command `name` in `dir`: `script` (node source) run by this node, behind a
 * `.cmd` on win32 and an `sh` script elsewhere. Reached through `withCommandOn`.
 */
export function fakeCommand(dir: string, name: string, script: string): void {
  const source = path.join(dir, `${name}.js`);
  fs.writeFileSync(source, script);
  if (PLATFORM.executableByExtension) {
    fs.writeFileSync(path.join(dir, `${name}.cmd`), `@ECHO off\r\n"${process.execPath}" "${source}" %*\r\n`);
  } else {
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${source}" "$@"\n`, { mode: 0o755 });
  }
}

/** The scripts of `fakeCommandInProcess`, by the path each is found at. */
const inProcess = new Map<string, string>();

/**
 * `fakeCommand` without its processes, for a stand-in run many times: the script runs in this process
 * where TET spawns the command, with a `process` of its own. It must run through without waiting; the
 * command's arguments reach it unescaped, which util.test.ts covers over real processes.
 */
export function fakeCommandInProcess(dir: string, name: string, script: string): void {
  const file = path.join(dir, PLATFORM.executableByExtension ? `${name}.exe` : name);
  // What the command is looked up by; never run.
  fs.writeFileSync(file, "", { mode: 0o755 });
  if (inProcess.size === 0) {
    const real = childProcess.spawn;
    const fake = (command: string, args: string[], options: SpawnOptions): ChildProcess => {
      const found = path.isAbsolute(command) ? command : path.join((process.env.PATH ?? "").split(path.delimiter)[0], command);
      const source = inProcess.get(found);
      return source === undefined ? real(command, args, options) : runInProcess(source, found, args, options);
    };
    childProcess.spawn = fake as typeof childProcess.spawn;
  }
  inProcess.set(file, script);
}

/** Runs `script` as the process of a spawn with `options` would, its output and exit told as a child's. */
function runInProcess(script: string, file: string, args: string[], options: SpawnOptions): ChildProcess {
  const [stdin, stdout, stderr] = (options.stdio as string[]).map((kind) => (kind === "pipe" ? new PassThrough() : null));
  const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr, pid: undefined, kill: () => false });
  stdin?.resume();
  setImmediate(() => {
    let code = 0;
    const exit = new Error("process.exit");
    const own = {
      argv: [process.execPath, file, ...args],
      stdout: { write: (text: string) => stdout?.write(text) },
      stderr: { write: (text: string) => stderr?.write(text) },
      exit: (status = 0) => {
        code = status;
        throw exit;
      },
    };
    try {
      // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call -- a test's own script
      new Function("process", "require", script)(own, createRequire(__filename));
    } catch (error) {
      if (error !== exit) {
        code = 1;
        stderr?.write(String(error));
      }
    }
    // `close` comes once every pipe is drained.
    const open = [stdout, stderr].filter((stream) => stream !== null);
    void Promise.all(open.map((stream) => new Promise((resolve) => stream.once("end", resolve)))).then(() =>
      child.emit("close", code, null),
    );
    open.forEach((stream) => stream.end());
  });
  return child as unknown as ChildProcess;
}

/** Sets `vars` in the environment (undefined: unset), and answers what puts them back. */
function setEnv(vars: Record<string, string | undefined>): () => void {
  const before = Object.keys(vars).map((name) => [name, process.env[name]] as const);
  const apply = (name: string, value: string | undefined): void => {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  };
  for (const [name, value] of Object.entries(vars)) {
    apply(name, value);
  }
  return () => {
    for (const [name, value] of before) {
      apply(name, value);
    }
  };
}

/** Runs `action` with `vars` set in the environment (undefined: unset), and puts back each one's
 *  value as it was, whatever `action` did to it meanwhile and however it ended. */
export function withEnv<T>(vars: Record<string, string | undefined>, action: () => T): T {
  const restore = setEnv(vars);
  try {
    return action();
  } finally {
    restore();
  }
}

/** `withEnv` for an action that waits: the values stay until its promise settles. */
export async function withEnvAsync<T>(vars: Record<string, string | undefined>, action: () => Promise<T>): Promise<T> {
  const restore = setEnv(vars);
  try {
    return await action();
  } finally {
    restore();
  }
}

/**
 * Puts the environment variables `names` back to their value now after each test of the describe
 * it is called in, for tests that set them as part of their setup.
 */
export function keepEnv(...names: string[]): void {
  const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  afterEach(() => {
    setEnv(before);
  });
}

/** Runs `action` with `dir` first on PATH, which is enough on win32 too (resolveCommand takes a
 *  name's first folder on PATH). */
export function withCommandOn<T>(dir: string, action: () => Promise<T>): Promise<T> {
  return withEnvAsync({ PATH: `${dir}${path.delimiter}${process.env.PATH}` }, action);
}

/** The repository: a test runs bundled from dist-test/, as deep as its file lies in test/. */
export const ROOT = (() => {
  let dir = __dirname;
  while (!fs.existsSync(path.join(dir, "package.json"))) {
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error(`no package.json above ${__dirname}`);
    }
    dir = parent;
  }
  return dir;
})();

/** The built CLI — the tests run what ships, not the source. */
export const CLI = path.join(ROOT, "dist", "tet-ctl.js");

export interface Run {
  status: number;
  stdout: string;
  stderr: string;
  /** Parsed stdout, when the CLI printed a result. */
  result: unknown;
}

/**
 * Runs the built CLI with the channel in its environment, as a TET terminal would. Async because
 * in ctl.test.ts the server runs on this event loop, which a `spawnSync` would block.
 */
export function tetCtl(args: string[], env: Record<string, string | undefined>, input = ""): Promise<Run> {
  return new Promise((resolve) => {
    // Never the host a sandboxed shell dials (TET_CONTROL_HOST): the CLI would reach the TET it
    // runs in, not the test's. A test asking for one passes it.
    const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, [CONTROL_ENV.host]: undefined, ...env } });
    // Always closed: a hook reads its payload here, and would wait forever on an open stdin.
    child.stdin.end(input);
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("close", (status) => {
      let result: unknown;
      try {
        result = JSON.parse(stdout);
      } catch {
        result = undefined;
      }
      resolve({ status: status ?? -1, stdout, stderr, result });
    });
  });
}

/**
 * `tetCtl` in a worker thread instead of a process, for the hundreds of runs of ctl.test.ts: the same
 * built CLI with arguments, environment, output and exit code of its own, at a fraction of the start.
 */
export async function tetCtlInWorker(args: string[], env: Record<string, string | undefined>, input = ""): Promise<Run> {
  const own = Object.entries({ ...process.env, [CONTROL_ENV.host]: undefined, ...env }).filter(([, value]) => value !== undefined);
  // Only a hook reads its stdin; closing one nobody reads keeps the worker from ending.
  const stdin = args[0] === "hook";
  const worker = new Worker(CLI, { argv: args, env: Object.fromEntries(own) as NodeJS.ProcessEnv, stdin, stdout: true, stderr: true });
  worker.stdin?.end(input);
  const read = async (stream: Readable): Promise<string> => {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk as Buffer));
    }
    return Buffer.concat(chunks).toString("utf8");
  };
  const exited = new Promise<number>((resolve, reject) => worker.once("exit", resolve).once("error", reject));
  const [status, stdout, stderr] = await Promise.all([exited, read(worker.stdout), read(worker.stderr)]);
  let result: unknown;
  try {
    result = JSON.parse(stdout);
  } catch {
    result = undefined;
  }
  return { status, stdout, stderr, result };
}

/** Runs `run` on every item, a few at a time: for commands that do not depend on each other's order. */
export async function inParallel<T>(items: readonly T[], run: (item: T) => Promise<void>): Promise<void> {
  const left = [...items];
  const worker = async (): Promise<void> => {
    for (let item = left.shift(); item !== undefined; item = left.shift()) {
      await run(item);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
}

/** A promise and what settles it. */
export function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Polls until `check` holds, or fails with `what` after `ms`. A thunk `what` is evaluated at
 * failure time, so it can include state gathered while polling (e.g. stderr).
 */
export async function eventually(what: string | (() => string), check: () => boolean | Promise<boolean>, ms = 1000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(200, ms / 20)));
  }
  assert.ok(await check(), `${typeof what === "function" ? what() : what} — not within ${ms}ms`);
}

/**
 * The real app on a profile of its own (`--user-data-dir`) with a token handed in, driven through
 * tet-ctl alone (app.test.ts, agents.test.ts).
 */
export interface TestApp {
  /** The electron started here — not the instance a `app-restart` leaves. */
  child: ChildProcess;
  /** Everything that electron wrote to stderr so far. */
  stderr(): string;
  ctl(...args: string[]): Promise<Run>;
  /** The environment a tab of `projectId` is started with: its ids and the token made for them. */
  asTab(projectId: string, tabId: string): Record<string, string | undefined>;
  /** The tab's latest output, read as that tab: `tabs-output` answers only within its project. */
  output(projectId: string, tabId: string): Promise<string>;
  /** The pid of the instance answering right now, if any. */
  alive(): Promise<number | undefined>;
}

/** Hidden when run locally, so no window takes the screen; CI runs it shown. */
export const WINDOW_ARGS: string[] = process.env.CI ? [] : ["--hide-window"];

/** A `tetCtl` environment reaching the TET on `port` as the run itself: it speaks for no tab, since
 *  the run's token takes no caller ids, and a run from a TET tab inherits some. */
export function runEnv(port: number, token: string): Record<string, string | undefined> {
  return {
    [CONTROL_ENV.port]: String(port),
    [CONTROL_ENV.token]: token,
    [CONTROL_ENV.projectId]: undefined,
    [CONTROL_ENV.worktree]: undefined,
    [CONTROL_ENV.tabId]: undefined,
  };
}

/** Starts TET and resolves once it answers; a start that never answers is killed before rejecting. */
export async function startApp(userData: string, token: string, startupMs: number): Promise<TestApp> {
  const env = runEnv(await findControlPort(userData), token);
  const args = [ROOT, `--user-data-dir=${userData}`, "--allow-shell-only"];
  if (PLATFORM.startsWithoutChromeSandbox) {
    args.push("--no-sandbox");
  }
  args.push(...WINDOW_ARGS);
  const electronPath: string = createRequire(__filename)("electron") as string;
  // Not a Claude Code session's own variables, when the tests run inside one (an agent tab): an
  // interactive `claude` started with them answers but writes no transcript.
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^CLAUDE(CODE$|_CODE_|_PID$|_EFFORT$)/.test(key)));
  const child = spawn(electronPath, args, {
    env: { ...inherited, [CONTROL_ENV.token]: token, ELECTRON_RUN_AS_NODE: undefined },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  const ctl = (...ctlArgs: string[]): Promise<Run> => tetCtl(ctlArgs, env);
  const asTab = (projectId: string, tabId: string): Record<string, string | undefined> => ({
    ...env,
    [CONTROL_ENV.token]: tabControlToken(token, { projectId }, tabId, HOST_SIDE),
    [CONTROL_ENV.projectId]: projectId,
    [CONTROL_ENV.tabId]: tabId,
  });
  const app: TestApp = {
    child,
    stderr: () => stderr,
    ctl,
    asTab,
    output: async (projectId, tabId) => {
      const read = await tetCtl(["tabs-output", tabId, "--kb", "64"], asTab(projectId, tabId));
      return (read.result as { output: string } | undefined)?.output ?? "";
    },
    alive: async () => {
      const run = await ctl("version");
      return run.status === 0 ? (run.result as { pid: number }).pid : undefined;
    },
  };
  try {
    await eventually(
      () => `tet answering on port ${env[CONTROL_ENV.port]}\n${stderr}`,
      async () => (await app.alive()) !== undefined,
      startupMs,
    );
  } catch (error) {
    // Nothing left holding the profile directory.
    if (child.pid !== undefined) {
      killApp(child.pid);
    }
    throw error;
  }
  return app;
}

/**
 * Ends the app started by `startApp`, `pid` the instance answering, and removes `dirs`. A pty's
 * conhost can hold a file a moment longer than the app; in the temp dir that's fine. Then an
 * unhandled exception fails the run even when every assertion passed — otherwise it shows only as
 * what it broke (e.g. a timeout behind Electron's frozen dialog). Covers the spawned instance only;
 * the one `app-restart` leaves is not on this pipe.
 */
export async function stopApp(app: TestApp | undefined, pid: number | undefined, dirs: string[]): Promise<void> {
  if (pid !== undefined) {
    killApp(pid);
  }
  await eventually("TET gone", async () => (await app?.alive()) === undefined, 10_000).catch(() => undefined);
  for (const dir of dirs) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
  const stderr = app?.stderr() ?? "";
  const uncaught = stderr.indexOf(UNCAUGHT_MARKER);
  if (uncaught >= 0) {
    assert.fail(`tet reported an uncaught exception:\n${stderr.slice(uncaught)}`);
  }
}

/** Ends the app; on win32 always by force, as the signal is not a thing there. */
export function killApp(target: number, signal: "SIGTERM" | "SIGKILL" = "SIGTERM"): void {
  if (PLATFORM.killsWithTaskkill) {
    // The whole tree: a shell tab is a process of its own under the app.
    spawnSync("taskkill", ["/pid", String(target), "/t", "/f"], { stdio: "ignore" });
  } else {
    try {
      process.kill(target, signal);
    } catch {
      // Already gone.
    }
  }
}

/** The global config of the tests: no hook samples copied into each new repository, no maintenance
 *  started after a commit, and no waiting for the disk. None of it changes what git answers. */
const GIT_CONFIG = "[init]\n\ttemplateDir =\n[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n[core]\n\tfsync = none\n";

/**
 * git without the machine's config: a signing key or a hook there would turn a commit into a
 * question. `name` gives each file a global config of its own, holding `GIT_CONFIG` alone.
 */
export function isolateGitConfig(name: string): void {
  const identity = {
    GIT_AUTHOR_NAME: "tet test",
    GIT_AUTHOR_EMAIL: "test@tet.invalid",
    GIT_COMMITTER_NAME: "tet test",
    GIT_COMMITTER_EMAIL: "test@tet.invalid",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(os.tmpdir(), name),
  };
  Object.assign(process.env, identity);
  fs.writeFileSync(identity.GIT_CONFIG_GLOBAL, GIT_CONFIG);
}

/** Runs git in `cwd`, failing the test on a non-zero exit; answers stdout, trimmed. */
export function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/** Writes `files` (name to content) into `dir` and commits them with what is already staged. */
export function commitFiles(dir: string, message: string, files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  git(dir, "add", "--", ...Object.keys(files));
  git(dir, "commit", "-q", "-m", message);
}

const templates = new Map<string, string>();

/** A temporary folder named after `prefix`, holding what `build` makes: made once per `key` and
 *  copied from then on, since a copy costs far less than the git processes it stands for. */
export function copyOf(key: string, prefix: string, build: (dir: string) => void): string {
  let template = templates.get(key);
  if (template === undefined) {
    template = tempDir("tet-template-");
    build(template);
    templates.set(key, template);
  }
  const dir = tempDir(prefix);
  fs.cpSync(template, dir, { recursive: true });
  return dir;
}

/** A repository on main with one commit, "base", of `files` (name to content), in a temporary
 *  folder named after `prefix`. */
export function initRepository(prefix: string, files?: Record<string, string>): string {
  const build = (dir: string): void => {
    git(dir, "init", "-q", "--initial-branch=main");
    commitFiles(dir, "base", files ?? { "a.txt": "committed\n" });
  };
  if (files === undefined) {
    return copyOf("repository", prefix, build);
  }
  const dir = tempDir(prefix);
  build(dir);
  return dir;
}

/** A bare repository on main, for a test that needs something to push to. */
export function initBare(prefix: string): string {
  return copyOf("bare", prefix, (dir) => git(dir, "init", "-q", "--bare", "--initial-branch=main"));
}

/** A bare repository served over http by `git http-backend`, behind a basic-auth login that can be
 *  changed while it runs (a revoked token). */
export interface HttpRemote {
  url: string;
  login: GitLogin;
  close: () => void;
}

export async function serveOverHttp(bare: string, login: GitLogin): Promise<HttpRemote> {
  const remote = { login: { ...login } };
  const server = http.createServer((request, response) => {
    const expected = `Basic ${Buffer.from(`${remote.login.username}:${remote.login.password}`).toString("base64")}`;
    if (request.headers.authorization !== expected) {
      response.writeHead(401, { "WWW-Authenticate": 'Basic realm="tet"' });
      response.end();
      return;
    }
    const url = new URL(request.url ?? "/", "http://localhost");
    // CGI: the request in the environment and on stdin, the response headers and body on stdout.
    const backend = spawn("git", ["http-backend"], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: path.dirname(bare),
        GIT_HTTP_EXPORT_ALL: "1",
        // A user makes receive-pack (push) available.
        REMOTE_USER: remote.login.username,
        REQUEST_METHOD: request.method ?? "GET",
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: request.headers["content-type"] ?? "",
        ...(request.headers["content-length"] ? { CONTENT_LENGTH: request.headers["content-length"] } : {}),
        HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
        GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
      },
    });
    request.pipe(backend.stdin);
    const chunks: Buffer[] = [];
    backend.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    backend.on("close", () => {
      const output = Buffer.concat(chunks);
      const crlf = output.indexOf("\r\n\r\n");
      const end = crlf !== -1 ? crlf : output.indexOf("\n\n");
      const gap = crlf !== -1 ? 4 : 2;
      let status = 200;
      const headers: Record<string, string> = {};
      for (const line of output.subarray(0, end).toString().split(/\r?\n/)) {
        const colon = line.indexOf(":");
        const name = line.slice(0, colon).trim();
        const value = line.slice(colon + 1).trim();
        if (name.toLowerCase() === "status") {
          status = parseInt(value, 10);
        } else if (name) {
          headers[name] = value;
        }
      }
      response.writeHead(status, headers);
      response.end(output.subarray(end + gap));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}/${path.basename(bare)}`,
    login: remote.login,
    close: () => server.close(),
  };
}

/** What each utility process's bundle serves (git-host.ts, explorer-host.ts), by its file name. */
const UTILITY_MODULES: Record<string, object | EmittingModule> = { "git-host.js": gitModule, "explorer-host.js": explorerReadModule };

/** A utility process the fake forked: `exit` ends it unasked, as a crash would. */
export interface FakeUtility {
  name: string;
  exit: (code: number) => void;
}

/** Every utility process the fake forked, oldest first. */
export const forkedUtilities: FakeUtility[] = [];

/**
 * The electron stub's `utilityProcess` serving each module in this process, as its host would, and
 * `modules` beside them (a test's own module for a bundle, an emitting one made fresh per fork).
 */
export function forkUtilitiesInProcess(modules: Record<string, object | EmittingModule> = {}): void {
  Object.assign(utilityProcess, {
    fork: (modulePath: string) => {
      const name = path.basename(modulePath);
      const listeners: ((message: UtilityOutput) => void)[] = [];
      const exits: ((code: number) => void)[] = [];
      const post = (message: UtilityOutput): void => listeners.forEach((listener) => listener(structuredClone(message)));
      const module = modules[name] ?? UTILITY_MODULES[name];
      const served: object = typeof module === "function" ? (module as EmittingModule)((event) => post({ event })) : module;
      const handle = serving(served, post);
      let ended = false;
      const exit = (code: number): void => {
        if (!ended) {
          ended = true;
          setImmediate(() => exits.forEach((listener) => listener(code)));
        }
      };
      forkedUtilities.push({ name, exit });
      return {
        on: (event: string, handler: (value: never) => void) => {
          if (event === "message") {
            listeners.push(handler as (message: UtilityOutput) => void);
          } else if (event === "exit") {
            exits.push(handler as (code: number) => void);
          }
        },
        postMessage: (message: UtilityMessage) => {
          if (ended) {
            throw new Error("The process has exited");
          }
          handle(structuredClone(message));
        },
        kill: () => exit(0),
      };
    },
  });
}
