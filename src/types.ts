export type BrushType = "pen" | "pencil" | "marker";
export type ToolKind = BrushType | "eraser" | "lasso";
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
  /** 0 = constant width, 1 = strong pressure variation (optional for v0.1 backward compat) */
  pressureSensitivity?: number;
  points: StrokePoint[];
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
}

export interface ToolSlot {
  id: string;
  kind: ToolKind;
  label: string;
  color: string;
  width: number;
  opacity: number;
  /** 0 = raw input, 1 = heavy smoothing */
  smoothing: number;
  /** 0 = no pressure effect, 1 = maximum pressure sensitivity */
  pressureSensitivity: number;
}

export interface InfiniteSketchSettings {
  defaultFolder: string;
  defaultBackground: BackgroundStyle;
  palmRejection: boolean;
  wheelSide: "left" | "right";
  twoFingerUndo: boolean;
  rotationSnap: boolean;
}

export const DEFAULT_SETTINGS: InfiniteSketchSettings = {
  defaultFolder: "",
  defaultBackground: "paper",
  palmRejection: true,
  wheelSide: "left",
  twoFingerUndo: true,
  rotationSnap: true,
};

/** COPIC-inspired calm sketching palette */
export const COPIC_PALETTE: { name: string; hex: string }[] = [
  { name: "Ink Black", hex: "#1e1f22" },
  { name: "Warm Gray 7", hex: "#5a5753" },
  { name: "Cool Gray 4", hex: "#9aa0a6" },
  { name: "Paper White", hex: "#f8f7f2" },
  { name: "Prussian Blue", hex: "#1d4e89" },
  { name: "Sky Blue", hex: "#3b82f6" },
  { name: "Teal", hex: "#0d9488" },
  { name: "Forest Green", hex: "#2f7d4c" },
  { name: "Olive", hex: "#84a92c" },
  { name: "Amber", hex: "#eab308" },
  { name: "Terracotta", hex: "#ea580c" },
  { name: "Crimson", hex: "#dc2626" },
  { name: "Rose", hex: "#e11d74" },
  { name: "Violet", hex: "#7c3aed" },
  { name: "Sepia", hex: "#7c4a2d" },
  { name: "Sand", hex: "#d4a373" },
];

export const DEFAULT_TOOL_SLOTS: ToolSlot[] = [
  {
    id: "slot-pen",
    kind: "pen",
    label: "ペン",
    color: "#1e1f22",
    width: 3.0,
    opacity: 1.0,
    smoothing: 0.2,
    pressureSensitivity: 0.75,
  },
  {
    id: "slot-pencil",
    kind: "pencil",
    label: "鉛筆",
    color: "#4a4a4f",
    width: 2.2,
    opacity: 0.72,
    smoothing: 0.12,
    pressureSensitivity: 0.65,
  },
  {
    id: "slot-marker",
    kind: "marker",
    label: "マーカー",
    color: "#eab308",
    width: 16.0,
    opacity: 0.35,
    smoothing: 0.3,
    pressureSensitivity: 0.15,
  },
  {
    id: "slot-eraser",
    kind: "eraser",
    label: "消しゴム",
    color: "#ef4444",
    width: 18.0,
    opacity: 1.0,
    smoothing: 0,
    pressureSensitivity: 0,
  },
  {
    id: "slot-lasso",
    kind: "lasso",
    label: "選択",
    color: "#3b82f6",
    width: 2.0,
    opacity: 1.0,
    smoothing: 0,
    pressureSensitivity: 0,
  },
];

export function createEmptyDocument(background: BackgroundStyle = "paper"): VecSketchDocument {
  return {
    version: 1,
    viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
    background,
    gridSize: 40,
    strokes: [],
  };
}

export function generateId(): string {
  return "s_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

/**
 * Serialize a VecSketchDocument to either .vecsketch.md (Markdown wrapped)
 * or raw .vecsketch JSON.
 */
export function serializeSketchFile(doc: VecSketchDocument, isMarkdown: boolean): string {
  const json = JSON.stringify(doc);
  if (!isMarkdown) return json;
  return [
    "---",
    "infinite-sketch: true",
    "---",
    "",
    "```infinite-sketch-json",
    json,
    "```",
    "",
  ].join("\n");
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
      return parsed as VecSketchDocument;
    }
  } catch {
    // Fallback to empty document
  }
  return createEmptyDocument(fallbackBg);
}
