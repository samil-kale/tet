/**
 * Bundles TET's own window with a made-up backend (`mock.ts`) into dist-demo/:
 *
 *   node scripts/demo/build.js
 *
 * dist-demo/index.html?scene=<one of scenes.ts>&live=<0|1> shows a scene in a browser; `live` plays
 * the ones that move. No project, account or file of this machine is read.
 */
const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");

const root = path.join(__dirname, "..", "..");
const outDir = path.join(root, "dist-demo");

/** The grammars the dummy files need; the others would only grow the bundle. */
const SHIKI = ["typescript", "tsx", "javascript", "jsx", "css", "json", "markdown", "html", "yaml", "shellscript"];
const MONACO = ["typescript", "javascript", "css", "markdown", "html", "yaml", "shell"];

/** What stands in for modules a plain page cannot run or does not need. */
const STUBS = {
  webgl: "export class WebglAddon { constructor() { throw new Error('WebGL is left out of the demo') } }",
  engine:
    "import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'; export const createOnigurumaEngine = async () => createJavaScriptRegexEngine({ forgiving: true });",
  none: "export default []; export const conf = {};",
};

/** Fails where the source no longer holds `from`, rather than bundling the app's own way silently. */
function swap(code, from, to) {
  if (!code.includes(from)) {
    throw new Error(`scripts/demo/build.js: not found any more: ${from}`);
  }
  return code.replace(from, () => to);
}

function demoPlugin(worker) {
  const icon = fs.readFileSync(path.join(root, "src/renderer/assets/icon.png")).toString("base64");
  const edits = {
    "src/renderer/App.tsx": (code) => swap(code, 'src="icon.png"', `src="data:image/png;base64,${icon}"`),
    "src/renderer/platform.ts": (code) => swap(code, "platformOf(detectPlatform())", 'platformOf("win32")'),
    // The page loads one script and one stylesheet, so the editor's worker and styles come with them.
    "src/renderer/editor/editor.ts": (code) =>
      swap(
        swap(
          code,
          'new Worker("./editor.worker.js")',
          `new Worker(URL.createObjectURL(new Blob([${JSON.stringify(worker)}], { type: "text/javascript" })))`,
        ),
        "document.head.append(styles);",
        "",
      ),
  };
  return {
    name: "demo",
    setup(build) {
      const stub = (name) => ({ path: name, namespace: "stub" });
      build.onResolve({ filter: /^@xterm\/addon-webgl$/ }, () => stub("webgl"));
      build.onResolve({ filter: /^shiki\/engine\/oniguruma$/ }, () => stub("engine"));
      build.onResolve({ filter: /^@shikijs\/langs\// }, ({ path: id, importer }) =>
        importer.includes("node_modules") || SHIKI.includes(id.split("/").pop()) ? undefined : stub("none"),
      );
      build.onResolve({ filter: /^monaco-editor\/languages\/definitions\// }, ({ path: id }) =>
        MONACO.includes(id.split("/")[3]) ? undefined : stub("none"),
      );
      build.onLoad({ filter: /.*/, namespace: "stub" }, ({ path: name }) => ({ contents: STUBS[name], resolveDir: root }));
      build.onLoad({ filter: /[\\/](App\.tsx|platform\.ts|editor\.ts)$/ }, ({ path: file }) => {
        const edit = edits[path.relative(root, file).replaceAll("\\", "/")];
        return edit && { contents: edit(fs.readFileSync(file, "utf8")), loader: file.endsWith("x") ? "tsx" : "ts" };
      });
    },
  };
}

async function build() {
  const shared = { bundle: true, minify: true, format: "iife", target: "chrome130", legalComments: "none" };
  const worker = await esbuild.build({
    ...shared,
    entryPoints: [require.resolve("monaco-editor/editor/editor.worker.js")],
    write: false,
  });
  await esbuild.build({
    ...shared,
    entryPoints: { "tet-demo": path.join(__dirname, "entry.ts") },
    outdir: outDir,
    platform: "browser",
    charset: "utf8",
    jsx: "automatic",
    loader: { ".ttf": "dataurl", ".woff": "dataurl", ".woff2": "dataurl", ".png": "dataurl" },
    plugins: [demoPlugin(worker.outputFiles[0].text)],
  });
  fs.writeFileSync(
    path.join(outDir, "index.html"),
    `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="tet-demo.css">
<script src="tet-demo.js"></script>
<div id="root" style="position:fixed;inset:0;overflow:hidden"></div>
<script>
const query = new URLSearchParams(location.search);
TETDemo.start(document.getElementById("root"), query.get("scene") || "overview", query.get("live") !== "0");
</script>
`,
  );
  return outDir;
}

module.exports = { build };

if (require.main === module) {
  build().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
