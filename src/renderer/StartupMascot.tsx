import { useEffect, useRef, useState } from "react";

/** The longest wait for the workspace's first work to settle before the mascot leaves regardless. */
const SETTLE_LIMIT_MS = 500;
/** How long the glyphs take to vanish, one after the other in scattered order. */
const DISSOLVE_MS = 450;
/** The most a frame moves the end on: after a stall it goes on where it stood instead of jumping. */
const MAX_FRAME_MS = 50;

/** The app icon's colours, the blue lighter than the icon's: thin glyphs must read on a dark ground. */
const BLUE = "#2f6fe0";
const RED = "#f20d26";

/** The glyphs from empty to dense. */
const RAMP = " .:-=+*#%@";
/** The grid the icon is drawn in, its cells in CSS pixels. */
const COLUMNS = 60;
const ROWS = 34;
const CELL_WIDTH = 4.34;
const CELL_HEIGHT = 7;
/** Each cell's density is the mean of this many samples a side. */
const SAMPLES = 4;

interface Glyph {
  char: string;
  x: number;
  y: number;
  color: string;
  /** When in the dissolve it vanishes, 0 to 1. */
  end: number;
}

/** The app icon in a box of 1200 by 1100. Its dark ring is a gap, which shows on any theme's ground. */
function drawIcon(ctx: CanvasRenderingContext2D): void {
  // The outline's stroke rounds the triangle's corners.
  ctx.fillStyle = BLUE;
  ctx.strokeStyle = BLUE;
  ctx.lineWidth = 130;
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(69, 135);
  ctx.lineTo(1131, 135);
  ctx.lineTo(584, 968);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.globalCompositeOperation = "destination-out";
  ctx.beginPath();
  ctx.arc(595, 469, 288, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = RED;
  ctx.beginPath();
  ctx.arc(595, 469, 202, 0, Math.PI * 2);
  ctx.fill();
}

/** The icon read back as glyphs. */
function iconGlyphs(): Glyph[] {
  const canvas = document.createElement("canvas");
  canvas.width = COLUMNS * SAMPLES;
  canvas.height = ROWS * SAMPLES;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.scale(canvas.width / 1200, canvas.height / 1100);
  drawIcon(ctx);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);

  const glyphs: Glyph[] = [];
  for (let row = 0; row < ROWS; row++) {
    for (let column = 0; column < COLUMNS; column++) {
      let covered = 0;
      let red = false;
      for (let sample = 0; sample < SAMPLES * SAMPLES; sample++) {
        const x = column * SAMPLES + (sample % SAMPLES);
        const y = row * SAMPLES + Math.floor(sample / SAMPLES);
        const pixel = (y * canvas.width + x) * 4;
        covered += data[pixel + 3] / 255;
        red ||= data[pixel] > data[pixel + 2];
      }
      const char = RAMP[Math.round((covered / (SAMPLES * SAMPLES)) * (RAMP.length - 1))];
      if (char !== " ") {
        glyphs.push({
          char,
          x: (column + 0.5) * CELL_WIDTH,
          y: (row + 0.5) * CELL_HEIGHT,
          color: red ? RED : BLUE,
          end: Math.random(),
        });
      }
    }
  }
  return glyphs;
}

/** Draws the glyphs still there at `progress` of the dissolve, from 0 to 1. */
function drawGlyphs(canvas: HTMLCanvasElement, glyphs: Glyph[], progress: number): void {
  const ctx = canvas.getContext("2d")!;
  const ratio = window.devicePixelRatio;
  // Setting the size clears the canvas and its state.
  canvas.width = Math.round(COLUMNS * CELL_WIDTH * ratio);
  canvas.height = Math.round(ROWS * CELL_HEIGHT * ratio);
  ctx.scale(ratio, ratio);
  ctx.font = `${CELL_HEIGHT}px ${getComputedStyle(canvas).fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const { char, x, y, color, end } of glyphs) {
    if (end >= progress) {
      ctx.fillStyle = color;
      ctx.fillText(char, x, y);
    }
  }
}

/**
 * What the window shows until the workspace stands: the app icon as ASCII art, standing still. It
 * dissolves over the workspace once `loading` ends and the workspace is idle: it is drawn on the main
 * thread, which the first terminals keep busy.
 */
export function StartupMascot({ loading }: { loading: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [glyphs] = useState(iconGlyphs);
  const [phase, setPhase] = useState<"shown" | "leaving" | "gone">("shown");

  useEffect(() => {
    if (loading) {
      return;
    }
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const idle = requestIdleCallback(() => setPhase(reduced ? "gone" : "leaving"), { timeout: SETTLE_LIMIT_MS });
    return () => cancelIdleCallback(idle);
  }, [loading]);

  useEffect(() => {
    const element = canvas.current;
    if (!element) {
      return;
    }
    drawGlyphs(element, glyphs, 0);
    if (phase !== "leaving") {
      return;
    }
    let progress = 0;
    let last = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      progress += Math.min(Math.max(0, now - last), MAX_FRAME_MS) / DISSOLVE_MS;
      last = now;
      if (progress >= 1) {
        setPhase("gone");
        return;
      }
      drawGlyphs(element, glyphs, progress);
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [phase, glyphs]);

  if (phase === "gone") {
    return null;
  }
  return (
    <div className={phase === "shown" ? "startup loading" : "startup"}>
      <canvas ref={canvas} className="startup-mascot" />
    </div>
  );
}
