const SVG_NS = "http://www.w3.org/2000/svg";

// 12-hue outer ring (rich tones) + 12-hue middle ring (soft/pastel tones) + 6 neutrals
const OUTER_HUES = [
  "#dc2626", // Red
  "#ea580c", // Orange
  "#f59e0b", // Amber
  "#eab308", // Yellow
  "#84cc16", // Lime
  "#22c55e", // Green
  "#0d9488", // Teal
  "#06b6d4", // Cyan
  "#3b82f6", // Blue
  "#4f46e5", // Indigo
  "#7c3aed", // Violet
  "#e11d74", // Rose
];

const MIDDLE_HUES = [
  "#fca5a5",
  "#fdba74",
  "#fcd34d",
  "#fef08a",
  "#bef264",
  "#86efac",
  "#5eead4",
  "#38d9e8",
  "#93c5fd",
  "#a5b4fc",
  "#c4b5fd",
  "#f9a8d4",
];

const NEUTRALS = [
  "#1e1f22", // Ink Black
  "#4a4a4f", // Charcoal
  "#7c4a2d", // Sepia
  "#9aa0a6", // Cool Gray
  "#d6d3cb", // Warm Light Gray
  "#f8f7f2", // Paper White
];

function polar(cx: number, cy: number, r: number, angleRad: number): [number, number] {
  return [cx + r * Math.cos(angleRad), cy + r * Math.sin(angleRad)];
}

function ringSectorPath(
  cx: number,
  cy: number,
  rInner: number,
  rOuter: number,
  a0: number,
  a1: number
): string {
  const [x0, y0] = polar(cx, cy, rOuter, a0);
  const [x1, y1] = polar(cx, cy, rOuter, a1);
  const [x2, y2] = polar(cx, cy, rInner, a1);
  const [x3, y3] = polar(cx, cy, rInner, a0);
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return [
    `M ${x0.toFixed(2)} ${y0.toFixed(2)}`,
    `A ${rOuter} ${rOuter} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`,
    `L ${x2.toFixed(2)} ${y2.toFixed(2)}`,
    `A ${rInner} ${rInner} 0 ${large} 0 ${x3.toFixed(2)} ${y3.toFixed(2)}`,
    "Z",
  ].join(" ");
}

/**
 * Renders a Concepts/COPIC-inspired concentric circular color wheel using safe SVG DOM APIs.
 */
export function renderColorWheel(
  parent: HTMLElement,
  activeColor: string,
  size: number,
  onPick: (hex: string) => void
): void {
  const wrap = parent.createDiv({ cls: "isketch-color-wheel-wrap" });
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 200 200");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.classList.add("isketch-color-wheel-svg");
  wrap.appendChild(svg);

  const cx = 100;
  const cy = 100;
  const normalizedActive = activeColor.toLowerCase();

  const addRing = (colors: string[], rInner: number, rOuter: number) => {
    const step = (Math.PI * 2) / colors.length;
    const gap = 0.025;
    colors.forEach((hex, idx) => {
      const a0 = -Math.PI / 2 + idx * step + gap;
      const a1 = -Math.PI / 2 + (idx + 1) * step - gap;
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", ringSectorPath(cx, cy, rInner, rOuter, a0, a1));
      path.setAttribute("fill", hex);
      const isSelected = hex.toLowerCase() === normalizedActive;
      path.setAttribute("stroke", isSelected ? "#ffffff" : "rgba(20,22,28,0.65)");
      path.setAttribute("stroke-width", isSelected ? "3" : "1");
      path.classList.add("isketch-cw-sector");
      path.addEventListener("click", (e) => {
        e.stopPropagation();
        onPick(hex);
      });
      svg.appendChild(path);
    });
  };

  addRing(OUTER_HUES, 70, 96);
  addRing(MIDDLE_HUES, 44, 68);
  addRing(NEUTRALS, 20, 42);

  // Center preview circle showing active color
  const center = document.createElementNS(SVG_NS, "circle");
  center.setAttribute("cx", String(cx));
  center.setAttribute("cy", String(cy));
  center.setAttribute("r", "16");
  center.setAttribute("fill", activeColor);
  center.setAttribute("stroke", "#ffffff");
  center.setAttribute("stroke-width", "2");
  svg.appendChild(center);
}
