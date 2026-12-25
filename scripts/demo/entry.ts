import { installApi } from "./mock";
import { installStorage, SCENES } from "./scenes";

let started = false;
/** Shows a scene in `root`, once per page; `live` plays it where it moves. */
async function start(root: HTMLElement, name: string, live: boolean): Promise<void> {
  if (started) {
    return;
  }
  started = true;
  const scene = SCENES[name] ?? SCENES.overview;
  installStorage(scene);
  scene.before?.();
  installApi();
  document.title = "TET";
  document.body.style.margin = "0";
  const filter = document.createElement("div");
  filter.innerHTML =
    '<svg class="svg-filters" aria-hidden="true"><filter id="foreground-tint" color-interpolation-filters="sRGB"><feFlood/><feComposite in2="SourceAlpha" operator="in"/></filter></svg>';
  document.body.append(filter);
  // The window controls Windows draws over the title bar.
  const controls = document.createElement("div");
  controls.setAttribute("aria-hidden", "true");
  controls.style.cssText = "position:fixed;top:0;right:0;height:40px;display:flex;z-index:1;color:#7d8590";
  controls.innerHTML = ["M0 5h10", "M.5.5h9v9h-9z", "M0 0l10 10M10 0L0 10"]
    .map(
      (d) =>
        `<span style="width:46px;display:grid;place-items:center"><svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor"><path d="${d}"/></svg></span>`,
    )
    .join("");
  document.body.append(controls);
  // styles.css paints the ground on the body, which a page showing `Window` may cover.
  const ground = document.createElement("style");
  ground.textContent = `#root { background: var(--tet-app-background); }
:root[data-background-gradient] #root { background:
  linear-gradient(to bottom, transparent, var(--tet-app-background)) 0 0 / 1000px 300px no-repeat,
  linear-gradient(to right, color-mix(in srgb, var(--tet-focusBorder) 50%, var(--tet-app-background)), var(--tet-app-background)) 0 0 / 1000px 300px no-repeat,
  var(--tet-app-background); }`;
  document.head.append(ground);
  if (!root.id) {
    root.id = "root";
  }
  await import("../../src/renderer/main");
  await document.fonts.ready;
  const moving = live && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  setTimeout(() => void scene.after?.(moving), 500);
}

/** What `Window` needs of the React of the page showing it. */
interface HostReact {
  createElement: (type: string, props: object) => unknown;
  useRef: (value: null) => { current: HTMLElement | null };
  useEffect: (run: () => void, deps: unknown[]) => void;
}

/** The demo as a component of a page with a React of its own, which only holds the box TET's draws into. */
function Window({ scene = "overview", live = true }: { scene?: string; live?: boolean | string }): unknown {
  const { createElement, useEffect, useRef } = (window as unknown as { React: HostReact }).React;
  const box = useRef(null);
  useEffect(() => {
    if (box.current) {
      void start(box.current, scene, live !== false && live !== "false");
    }
  }, []);
  return createElement("div", { ref: box, id: "root", style: { position: "fixed", inset: 0, overflow: "hidden" } });
}

Object.assign(window, { TETDemo: { Window, start } });
