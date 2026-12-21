// Kinetic brush next to "I'm": six dots that turn into the word "Fabián" while hovered.
//
// Same idea as the path-brush morphing tool: sample each path into a fixed number of points once, then
// blend between the two point sets every frame and stamp dots along the result at a fixed spacing.
// Path A is the outline of the word (fabian-path.js), path B is a straight line with the dots on it.

const CONFIG = {
  points: 1000,    // cached points per path
  spacing: 5,      // distance between stamps on the word, in 1080-unit canvas space
  size: [8, 30],   // stamp diameter (word, dots); small on the word so the filled glyph keeps the weight of the font
  dots: 6,         // number of dots at rest
  duration: 1.6,   // seconds for the dots to turn into the word, and back
  color: "#000000",
};

const BASE = 1080;                 // the canvas is drawn in a 1080 x 1080 coordinate space and scaled to fit
const CAP_TOP = 9.1;               // cap height of the F in the SVG
const BASELINE = 75.1;
const TWO_PI = Math.PI * 2;

const canvas = document.querySelector(".brush");
const ctx = canvas.getContext("2d");
const intro = document.querySelector(".intro");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

// ---- Path data ------------------------------------------------------------------------------------------

// Samples a path into n evenly spaced points (flat x, y array) and returns them with the path's bounding box.
function samplePath(d, n) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", d);
  svg.style.cssText = "position:absolute;width:0;height:0;visibility:hidden";
  svg.appendChild(path);
  document.body.appendChild(svg);

  const total = path.getTotalLength();
  const pts = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const p = path.getPointAtLength((total * i) / (n - 1));
    pts[i * 2] = p.x;
    pts[i * 2 + 1] = p.y;
  }
  const box = path.getBBox();
  svg.remove();
  return { pts, box };
}

const word = samplePath(FABIAN_PATH, CONFIG.points);
const glyph = new Path2D(FABIAN_PATH); // solid glyph, drawn under the stamps so the letters have no white inside

// ---- Layout ---------------------------------------------------------------------------------------------

// Everything below is in canvas units and is recomputed by layout().
const cacheA = new Float32Array(CONFIG.points * 2); // the word
const cacheB = new Float32Array(CONFIG.points * 2); // the line of dots
const jump = new Uint8Array(CONFIG.points);         // 1 where the word's outline jumps from one letter to the next
let glyphTransform = [1, 0, 0, 1, 0, 0];
let glyphScale = 1;
let dotSpacing = 1;

// Sizes the word to the cap height of "I'm", puts it on the same baseline one space to the right, and
// rebuilds both point caches.
function layout() {
  const canvasRect = canvas.getBoundingClientRect();
  const introRect = intro.getBoundingClientRect();
  const unit = canvasRect.width / BASE; // css px per canvas unit

  const style = getComputedStyle(intro);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const cap = ctx.measureText("I");
  const space = ctx.measureText(" ").width;
  ctx.restore();

  const baselineCss = introRect.top + cap.fontBoundingBoxAscent;
  const leftCss = introRect.right + space;

  glyphScale = cap.actualBoundingBoxAscent / (BASELINE - CAP_TOP) / unit;
  const wordWidth = word.box.width * glyphScale;
  // The outline stroke drawn around the glyph grows the letters by half its width; sit them on the baseline anyway.
  const ox = (leftCss - canvasRect.left) / unit - word.box.x * glyphScale;
  const oy = (baselineCss - canvasRect.top) / unit - BASELINE * glyphScale - CONFIG.size[0] / 2;
  glyphTransform = [glyphScale, 0, 0, glyphScale, ox, oy];

  // Path A: the word.
  for (let i = 0; i < CONFIG.points; i++) {
    cacheA[i * 2] = ox + word.pts[i * 2] * glyphScale;
    cacheA[i * 2 + 1] = oy + word.pts[i * 2 + 1] * glyphScale;
  }

  // Path B: a line as wide as the word, centred on its cap height. The spacing puts exactly `dots` stamps on it
  // (the first lands on the start point); the small subtraction keeps the last one from being lost to rounding.
  dotSpacing = wordWidth / (CONFIG.dots - 1) - 0.01;
  const lineY = oy + ((CAP_TOP + BASELINE) / 2) * glyphScale;
  for (let i = 0; i < CONFIG.points; i++) {
    cacheB[i * 2] = ox + word.box.x * glyphScale + (wordWidth * i) / (CONFIG.points - 1);
    cacheB[i * 2 + 1] = lineY;
  }

  // No stamps are laid along the long segments that jump between letters.
  const jumpLimit = CONFIG.spacing * 4;
  for (let i = 1; i < CONFIG.points; i++) {
    const dx = cacheA[i * 2] - cacheA[i * 2 - 2];
    const dy = cacheA[i * 2 + 1] - cacheA[i * 2 - 1];
    jump[i] = Math.hypot(dx, dy) > jumpLimit ? 1 : 0;
  }
}

// ---- Rendering ------------------------------------------------------------------------------------------

// m is 0 on the word and 1 on the dots.
function render(m) {
  const scale = canvas.width / BASE;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, BASE, BASE);
  ctx.fillStyle = CONFIG.color;

  // The solid glyph is only visible while the word is nearly formed.
  const solid = Math.max(0, 1 - m / 0.2);
  if (solid > 0) {
    ctx.save();
    ctx.globalAlpha = solid;
    ctx.transform(...glyphTransform);
    ctx.fill(glyph);
    // A thin stroke on the outline closes the tiny gaps between stamps along the glyph edge.
    ctx.lineJoin = "round";
    ctx.lineWidth = CONFIG.size[0] / glyphScale;
    ctx.stroke(glyph);
    ctx.restore();
  }

  const spacing = CONFIG.spacing + (dotSpacing - CONFIG.spacing) * m;
  const radius = (CONFIG.size[0] + (CONFIG.size[1] - CONFIG.size[0]) * m) / 2;
  const ignoreJumps = m >= 0.98; // by now the paths are close enough to a line that jumps no longer matter

  // Walk the blended path, laying a dot every `spacing` units of arc length. All dots go into one path.
  ctx.beginPath();
  let px = 0, py = 0, carry = 0;
  for (let i = 0; i < CONFIG.points; i++) {
    const ax = cacheA[i * 2], ay = cacheA[i * 2 + 1];
    const x = ax + (cacheB[i * 2] - ax) * m;
    const y = ay + (cacheB[i * 2 + 1] - ay) * m;

    if (i === 0) {
      px = x; py = y; carry = spacing;
      addDot(px, py, radius);
      continue;
    }
    if (jump[i] && !ignoreJumps) {
      px = x; py = y; carry = spacing;
      continue;
    }

    let dist = Math.hypot(x - px, y - py);
    while (dist > 0 && carry <= dist) {
      const t = carry / dist;
      px += (x - px) * t;
      py += (y - py) * t;
      dist -= carry;
      carry = spacing;
      addDot(px, py, radius);
    }
    carry -= dist;
    px = x; py = y;
  }
  ctx.fill();
}

function addDot(x, y, r) {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, TWO_PI);
}

// ---- Animation ------------------------------------------------------------------------------------------

// The frame loop only runs while something is changing, so the page costs nothing at rest.
let progress = 0; // 0 = dots, 1 = word
let hovering = false;
let frame = 0;
let lastTime = 0;

function requestFrame() {
  if (frame) return;
  lastTime = performance.now();
  frame = requestAnimationFrame(tick);
}

function tick(time) {
  frame = 0;
  const dt = Math.min(Math.max((time - lastTime) / 1000, 0), 0.1);
  lastTime = time;

  const step = reducedMotion.matches ? 1 : dt / CONFIG.duration;
  progress = hovering ? Math.min(1, progress + step) : Math.max(0, progress - step);

  render(1 - (1 - Math.cos(progress * Math.PI)) / 2); // eased on a sine
  if (progress !== (hovering ? 1 : 0)) {
    frame = requestAnimationFrame(tick);
  }
}

// ---- Setup ----------------------------------------------------------------------------------------------

function resize() {
  const size = Math.round(canvas.clientWidth * (window.devicePixelRatio || 1));
  if (canvas.width !== size) canvas.width = canvas.height = size;
  layout();
  render(1 - (1 - Math.cos(progress * Math.PI)) / 2);
}

new ResizeObserver(resize).observe(canvas);
document.fonts.ready.then(resize); // "I'm" changes size and width once the web font arrives

// Hovering "I'm" or the middle strip of the (square) canvas triggers the morph.
const hoverTargets = [
  { el: canvas, inset: 0.3 },
  { el: intro, inset: 0 },
];

window.addEventListener("pointermove", (e) => {
  const over = hoverTargets.some(({ el, inset }) => {
    const r = el.getBoundingClientRect();
    const band = r.height * inset;
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top + band && e.clientY <= r.bottom - band;
  });
  setHovering(over);
});
document.addEventListener("pointerleave", () => setHovering(false));

function setHovering(value) {
  if (value === hovering) return;
  hovering = value;
  requestFrame();
}
