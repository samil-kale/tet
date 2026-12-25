/**
 * Takes the README's images, docs/readme/<name>.webp, from the demo (`build.js`):
 *
 *   node scripts/demo/images.js [name ...]
 *
 * Needs Chrome (`CHROME` names its executable where it is not found) and Python with Pillow, which
 * packs the frames (`pack.py`). Without names it takes all of `IMAGES`. Look at each before
 * committing it.
 */
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { build } = require("./build");

/**
 * By image: its scene, the window's size, and the clip of it shown (x, y, width, height), taken `at`
 * so many ms after loading, or recorded `from` to `until`.
 */
const IMAGES = {
  overview: { scene: "overview", size: [1280, 800], clip: [0, 0, 1280, 800], scale: 1.5, from: 1900, until: 17500 },
  split: { scene: "split", size: [1100, 520], clip: [296, 34, 764, 480], from: 1700, until: 13500 },
  commit: { scene: "commit", clip: [350, 219, 740, 462], from: 900, until: 5200 },
  attention: { scene: "notifications", size: [1060, 425], clip: [296, 0, 764, 425], at: 5000 },
  worktrees: { scene: "worktrees", clip: [0, 0, 680, 425], at: 4000 },
  diff: { scene: "diff", clip: [296, 34, 760, 475], at: 12000 },
  graph: { scene: "graph", size: [1140, 900], clip: [376, 0, 764, 478], at: 4000 },
  issues: { scene: "issues", clip: [296, 34, 740, 462], at: 5000 },
  pulls: { scene: "pulls", clip: [296, 34, 740, 462], at: 5000 },
  contacts: { scene: "contacts", clip: [296, 160, 760, 475], at: 6000 },
  files: { scene: "files", clip: [680, 34, 760, 475], at: 9000 },
  commands: { scene: "commands", size: [1060, 425], clip: [296, 0, 764, 425], at: 4500 },
  sandbox: { scene: "sbx", clip: [310, 190, 820, 512], at: 5000 },
};
const FRAME_MS = 100;

const CHROMES = [
  process.env.CHROME,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A headless Chrome, driven over its DevTools protocol. */
async function startChrome(profile) {
  const executable = CHROMES.find((file) => file && fs.existsSync(file));
  if (!executable) {
    throw new Error("Chrome not found: set CHROME to its executable");
  }
  // A port of Chrome's own choosing, which it writes into its profile.
  const portFile = path.join(profile, "DevToolsActivePort");
  fs.rmSync(portFile, { force: true });
  spawn(
    executable,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  for (let i = 0; i < 50 && !fs.existsSync(portFile); i++) {
    await sleep(200);
  }
  const [port, endpoint] = fs.readFileSync(portFile, "utf8").trim().split("\n");
  const socket = new WebSocket(`ws://127.0.0.1:${port}${endpoint}`);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("Chrome does not answer"));
  });
  let lastId = 0;
  const waiting = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    const call = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) {
      call?.reject(new Error(message.error.message));
    } else {
      call?.resolve(message.result);
    }
  };
  return (method, params = {}, sessionId = undefined) =>
    new Promise((resolve, reject) => {
      const id = ++lastId;
      waiting.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
}

/** Writes an image's frames and the times they were taken at into `framesDir`/<name>. */
async function take(send, page, framesDir, name) {
  const { scene, size = [1440, 900], clip, scale = 2, at, from, until } = IMAGES[name];
  const dir = path.join(framesDir, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  // A window of its own: one behind another is not drawn.
  const { browserContextId } = await send("Target.createBrowserContext");
  const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId, newWindow: true });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const [width, height] = size;
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: false }, sessionId);
  await send("Page.navigate", { url: `${page}?scene=${scene}&live=${until ? 1 : 0}` }, sessionId);
  const start = Date.now();
  const times = [];
  await sleep(at ?? from);
  do {
    const time = Date.now() - start;
    const { data } = await send(
      "Page.captureScreenshot",
      { format: "png", clip: { x: clip[0], y: clip[1], width: clip[2], height: clip[3], scale: 1 }, optimizeForSpeed: true },
      sessionId,
    );
    fs.writeFileSync(path.join(dir, `${times.length}.png`), Buffer.from(data, "base64"));
    times.push(time);
    await sleep(Math.max(0, FRAME_MS - (Date.now() - start - time)));
  } while (until && Date.now() - start < until);
  fs.writeFileSync(path.join(dir, "times.json"), JSON.stringify(times));
  await send("Target.closeTarget", { targetId });
}

async function main() {
  const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(IMAGES);
  const unknown = names.filter((name) => !IMAGES[name]);
  if (unknown.length > 0) {
    throw new Error(`unknown: ${unknown.join(", ")}; there are ${Object.keys(IMAGES).join(", ")}`);
  }
  const outDir = await build();
  const framesDir = path.join(outDir, "frames");
  const page = pathToFileURL(path.join(outDir, "index.html")).href;
  const send = await startChrome(path.join(outDir, "chrome"));
  try {
    // The recordings on their own, so that the others cost them no frames.
    await Promise.all(names.filter((name) => !IMAGES[name].until).map((name) => take(send, page, framesDir, name)));
    await Promise.all(names.filter((name) => IMAGES[name].until).map((name) => take(send, page, framesDir, name)));
  } finally {
    await send("Browser.close");
  }
  const target = path.join(__dirname, "..", "..", "docs", "readme");
  const python = ["python3", "python"].find((command) => spawnSync(command, ["-c", "import PIL"]).status === 0);
  if (!python) {
    throw new Error("Python with Pillow not found");
  }
  const packed = spawnSync(python, [path.join(__dirname, "pack.py"), framesDir, target, ...names], { stdio: "inherit" });
  process.exit(packed.status ?? 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
