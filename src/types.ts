export type BrushType = "pen" | "pencil" | "marker" | "fill";
export type ShapeType = "rect" | "ellipse" | "line";
export type ToolKind = BrushType | "eraser" | "lasso" | "nudge" | "text" | ShapeType;
export type BackgroundStyle = "paper" | "grid" | "dot" | "dark" | "dark-grid";

/** [x, y, pressure] tuple for compact JSON serialization */
export type StrokePoint = [number, number, number];

/** [minX, minY, maxX, maxY] */
export type BBox = [number, number, number, number];

export interface Stroke {
  id: string;
  tool: BrushType;
  color: string;
  width: number;
  opacity: number;
  /** 0 = constant width, 1 = strong pressure variation */
  pressureSensitivity?: number;
  /** Rendering layer: 0 = background fill layer, 1 = normal ink layer */
  layer?: number;
  /** Render crisp sharp corners (used by rectangle/line shapes) */
  sharpCorners?: boolean;
  points: StrokePoint[];
  bbox: BBox;
}

export interface TextItem {
  id: string;
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
  /** Optional wrap width in world units (PowerPoint-style text box) */
  width?: number;
  rotation: number;
  layer: number;
  bbox: BBox;
}

export interface ImageItem {
  id: string;
  /** Vault-relative file path */
  path: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  layer: number;
  bbox: BBox;
}

export interface Viewport {
  /** World coordinate at screen center X */
  x: number;
  /** World coordinate at screen center Y */
  y: number;
  /** Scale factor (pixels per world unit) */
  zoom: number;
  /** Rotation in radians */
  rotation: number;
}

export interface VecSketchDocument {
  version: 1;
  viewport: Viewport;
  background: BackgroundStyle;
  gridSize: number;
  strokes: Stroke[];
  texts?: TextItem[];
  images?: ImageItem[];
}

export interface ToolSlot {
  id: string;
  kind: ToolKind;
  label: string;
  icon?: string;
  color: string;
  width: number;
  opacity: number;
  /** 0 = raw input, 1 = heavy smoothing */
  smoothing: number;
  /** 0 = no pressure effect, 1 = maximum pressure sensitivity */
  pressureSensitivity: number;
}

export interface PenPreset {
  id: string;
  name: string;
  kind: BrushType;
  color: string;
  width: number;
  opacity: number;
  smoothing: number;
  pressureSensitivity: number;
}

export interface InfiniteSketchSettings {
  defaultFolder: string;
  defaultBackground: BackgroundStyle;
  palmRejection: boolean;
  wheelSide: "left" | "right";
  wheelSlotCount: number;
  twoFingerUndo: boolean;
  rotationSnap: boolean;
  toolSlots: ToolSlot[];
  presets: PenPreset[];
}

/** COPIC-inspired calm sketching palette */
export const COPIC_PALETTE: { name: string; hex: string }[] = [
  { name: "Ink Black", hex: "#1e1f22" },
  { name: "Warm Gray 7", hex: "#5a5753" },
  { name: "Cool Gray 4", hex: "#9aa0a6" },
  { name: "Paper White", hex: "#f8f7f2" },
  { name: "Prussian Blue", hex: "#1d4e89" },
  { name: "Sky Blue", hex: "#3b82f6" },
  { name: "Cyan Fill", hex: "#38d9e8" },
  { name: "Teal", hex: "#0d9488" },
  { name: "Forest Green", hex: "#2f7d4c" },
  { name: "Olive", hex: "#84a92c" },
  { name: "Amber", hex: "#eab308" },
  { name: "Terracotta", hex: "#ea580c" },
  { name: "Crimson", hex: "#dc2626" },
  { name: "Rose", hex: "#e11d74" },
  { name: "Violet", hex: "#7c3aed" },
  { name: "Sepia", hex: "#7c4a2d" },
];

/** Default drawing wheel slots (Select & Text live in the top bar) */
export const DEFAULT_TOOL_SLOTS: ToolSlot[] = [
  {
    id: "slot-fixed-pen",
    kind: "pen",
    label: "固定ペン",
    icon: "pen-line",
    color: "#1c1b1a",
    width: 2.6,
    opacity: 1.0,
    smoothing: 0.18,
    pressureSensitivity: 0.0,
  },
  {
    id: "slot-g-pen",
    kind: "pen",
    label: "Gペン",
    icon: "pen-tool",
    color: "#1c1b1a",
    width: 3.6,
    opacity: 1.0,
    smoothing: 0.22,
    pressureSensitivity: 0.9,
  },
  {
    id: "slot-fill",
    kind: "fill",
    label: "範囲塗り",
    icon: "paint-bucket",
    color: "#4db8b3",
    width: 2.0,
    opacity: 0.78,
    smoothing: 0.25,
    pressureSensitivity: 0.0,
  },
  {
    id: "slot-eraser",
    kind: "eraser",
    label: "消しゴム",
    icon: "eraser",
    color: "#d64545",
    width: 18.0,
    opacity: 1.0,
    smoothing: 0,
    pressureSensitivity: 0,
  },
  {
    id: "slot-sub-pen",
    kind: "pen",
    label: "R29 赤",
    icon: "pen-line",
    color: "#d64545",
    width: 2.4,
    opacity: 1.0,
    smoothing: 0.18,
    pressureSensitivity: 0.0,
  },
];

export const DEFAULT_PRESETS: PenPreset[] = [
  {
    id: "preset-fine-fixed",
    name: "100 極細ペン",
    kind: "pen",
    color: "#1c1b1a",
    width: 1.6,
    opacity: 1.0,
    smoothing: 0.15,
    pressureSensitivity: 0.0,
  },
  {
    id: "preset-gpen-ink",
    name: "100 Gペン",
    kind: "pen",
    color: "#1c1b1a",
    width: 4.0,
    opacity: 1.0,
    smoothing: 0.22,
    pressureSensitivity: 0.95,
  },
  {
    id: "preset-highlighter",
    name: "Y17 マーカー",
    kind: "marker",
    color: "#e8bd41",
    width: 16.0,
    opacity: 0.35,
    smoothing: 0.28,
    pressureSensitivity: 0.0,
  },
  {
    id: "preset-red-memo",
    name: "R29 赤注釈",
    kind: "pen",
    color: "#d64545",
    width: 2.4,
    opacity: 1.0,
    smoothing: 0.18,
    pressureSensitivity: 0.0,
  },
  {
    id: "preset-blue-rough",
    name: "B26 下描き",
    kind: "pen",
    color: "#3d7ec2",
    width: 2.4,
    opacity: 0.45,
    smoothing: 0.2,
    pressureSensitivity: 0.5,
  },
  {
    id: "preset-shadow-fill",
    name: "W7 影塗り",
    kind: "fill",
    color: "#524f4b",
    width: 2.0,
    opacity: 0.28,
    smoothing: 0.25,
    pressureSensitivity: 0.0,
  },
  {
    id: "preset-aqua-fill",
    name: "BG15 アクア塗り",
    kind: "fill",
    color: "#4db8b3",
    width: 2.0,
    opacity: 0.78,
    smoothing: 0.25,
    pressureSensitivity: 0.0,
  },
];

export const DEFAULT_SETTINGS: InfiniteSketchSettings = {
  defaultFolder: "",
  defaultBackground: "paper",
  palmRejection: true,
  wheelSide: "left",
  wheelSlotCount: 5,
  twoFingerUndo: true,
  rotationSnap: true,
  toolSlots: DEFAULT_TOOL_SLOTS.map((s) => ({ ...s })),
  presets: DEFAULT_PRESETS.map((p) => ({ ...p })),
};

export function createEmptyDocument(background: BackgroundStyle = "paper"): VecSketchDocument {
  return {
    version: 1,
    viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
    background,
    gridSize: 40,
    strokes: [],
    texts: [],
    images: [],
  };
}

export function generateId(): string {
  return "s_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function getStrokeLayer(stroke: Stroke): number {
  if (typeof stroke.layer === "number") return stroke.layer;
  return stroke.tool === "fill" ? 0 : 1;
}

/** Extract Obsidian [[wikilinks]] and URLs from a text string. */
export function extractLinkTarget(
  text: string
): { type: "wikilink" | "url"; target: string } | null {
  const wiki = text.match(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/);
  if (wiki && wiki[1]) {
    return { type: "wikilink", target: wiki[1].trim() };
  }
  const url = text.match(/https?:\/\/[^\s)]+/);
  if (url && url[0]) {
    return { type: "url", target: url[0] };
  }
  return null;
}

/**
 * Serialize a VecSketchDocument to either .vecsketch.md (Markdown wrapped + wikilinks for Graph View!)
 * or raw .vecsketch JSON.
 */
export function serializeSketchFile(doc: VecSketchDocument, isMarkdown: boolean): string {
  const json = JSON.stringify(doc);
  if (!isMarkdown) return json;

  // Collect all [[wikilinks]] from text boxes so Obsidian Graph View & Backlinks index them!
  const wikilinks = new Set<string>();
  for (const t of doc.texts ?? []) {
    const matches = t.text.matchAll(/\[\[([^\]]+)\]\]/g);
    for (const m of matches) {
      wikilinks.add(`[[${m[1]}]]`);
    }
  }

  const lines: string[] = ["---", "infinite-sketch: true", "---"];
  if (wikilinks.size > 0) {
    lines.push("", Array.from(wikilinks).join(" "));
  }
  lines.push("", "```infinite-sketch-json", json, "```", "");
  return lines.join("\n");
}

/**
 * Parse either .vecsketch.md or raw .vecsketch JSON.
 */
export function parseSketchFile(
  raw: string,
  fallbackBg: BackgroundStyle
): VecSketchDocument {
  const trimmed = raw.trim();
  if (!trimmed) return createEmptyDocument(fallbackBg);

  let jsonStr = trimmed;
  if (!trimmed.startsWith("{")) {
    const match = trimmed.match(/```infinite-sketch-json\s*([\s\S]*?)```/);
    if (match && match[1]) {
      jsonStr = match[1].trim();
    } else {
      return createEmptyDocument(fallbackBg);
    }
  }

  try {
    const parsed = JSON.parse(jsonStr);
    if (parsed && parsed.version === 1 && Array.isArray(parsed.strokes)) {
      if (!Array.isArray(parsed.texts)) {
        parsed.texts = [];
      }
      if (!Array.isArray(parsed.images)) {
        parsed.images = [];
      }
      return parsed as VecSketchDocument;
    }
  } catch {
    // Fallback to empty document
  }
  return createEmptyDocument(fallbackBg);
}
