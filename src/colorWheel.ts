const SVG_NS = "http://www.w3.org/2000/svg";

// Authentic COPIC Marker inspired palette:
// Outer ring: 12 rich mid-deep COPIC tones (paper-friendly, refined saturation)
const OUTER_COPIC: { code: string; hex: string }[] = [
  { code: "R29 Lipstick Red", hex: "#d64545" },
  { code: "YR07 Cadmium Orange", hex: "#e6733c" },
  { code: "Y17 Golden Yellow", hex: "#e8bd41" },
  { code: "YG06 Yellowish Green", hex: "#8cb853" },
  { code: "G17 Forest Green", hex: "#2f8c66" },
  { code: "BG15 Aqua", hex: "#4db8b3" },
  { code: "B26 Cobalt Blue", hex: "#3d7ec2" },
  { code: "B39 Prussian Blue", hex: "#315282" },
  { code: "BV08 Blue Violet", hex: "#6f5da8" },
  { code: "RV29 Crimson", hex: "#c74878" },
  { code: "E37 Sepia", hex: "#9c6b43" },
  { code: "E27 Milk Chocolate", hex: "#6e4d37" },
];

// Middle ring: 12 soft pastel COPIC tones (ideal for fills & highlights)
const MIDDLE_COPIC: { code: string; hex: string }[] = [
  { code: "R20 Blush", hex: "#f5c4be" },
  { code: "YR00 Powder Pink", hex: "#f7d4bc" },
  { code: "Y02 Canary", hex: "#f7ea9c" },
  { code: "YG01 Green Bice", hex: "#d5e8a8" },
  { code: "G00 Jade Green", hex: "#c2e6d6" },
  { code: "BG000 Pale Aqua", hex: "#c7ecec" },
  { code: "B00 Frost Blue", hex: "#c2e0f4" },
  { code: "B41 Powder Blue", hex: "#c4d6eb" },
  { code: "BV00 Mauve Shadow", hex: "#d6cfe8" },
  { code: "RV02 Sugared Almond", hex: "#f2cde0" },
  { code: "E31 Brick Beige", hex: "#e6d2b8" },
  { code: "E00 Cotton Pearl", hex: "#f4e5d8" },
];

// Inner ring: COPIC Warm Grays & Black/Paper White
const NEUTRALS_COPIC: { code: string; hex: string }[] = [
  { code: "100 Black", hex: "#1c1b1a" },
  { code: "W7 Warm Gray 7", hex: "#524f4b" },
  { code: "W5 Warm Gray 5", hex: "#827e78" },
  { code: "W3 Warm Gray 3", hex: "#b3afa8" },
  { code: "W1 Warm Gray 1", hex: "#dcd9d2" },
  { code: "0 Paper White", hex: "#f8f7f2" },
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
 * Renders a COPIC-inspired concentric circular color wheel using safe SVG DOM APIs.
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

  const addRing = (items: { code: string; hex: string }[], rInner: number, rOuter: number) => {
    const step = (Math.PI * 2) / items.length;
    const gap = 0.022;
    items.forEach((item, idx) => {
      const a0 = -Math.PI / 2 + idx * step + gap;
      const a1 = -Math.PI / 2 + (idx + 1) * step - gap;
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", ringSectorPath(cx, cy, rInner, rOuter, a0, a1));
      path.setAttribute("fill", item.hex);
      const isSelected = item.hex.toLowerCase() === normalizedActive;
      path.setAttribute("stroke", isSelected ? "#ffffff" : "rgba(24,24,28,0.55)");
      path.setAttribute("stroke-width", isSelected ? "3" : "1");
      path.classList.add("isketch-cw-sector");
      const title = document.createElementNS(SVG_NS, "title");
      title.textContent = item.code;
      path.appendChild(title);
      path.addEventListener("click", (e) => {
        e.stopPropagation();
        onPick(item.hex);
      });
      svg.appendChild(path);
    });
  };

  addRing(OUTER_COPIC, 70, 96);
  addRing(MIDDLE_COPIC, 44, 68);
  addRing(NEUTRALS_COPIC, 20, 42);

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
