import { bboxesOverlap, combineBBoxes, getVisibleWorldBBox, Point2D } from "./geometry";
import { BackgroundStyle, Stroke, VecSketchDocument } from "./types";

export interface RenderOverlayState {
  activeStroke: Stroke | null;
  selectedIds: Set<string>;
  lassoPoints: Point2D[];
  eraserCursor: { x: number; y: number; radius: number } | null;
}

const BG_COLORS: Record<BackgroundStyle, { bg: string; line: string }> = {
  paper: { bg: "#f7f5ef", line: "rgba(120, 115, 105, 0.14)" },
  grid: { bg: "#f7f5ef", line: "rgba(90, 110, 130, 0.16)" },
  dot: { bg: "#f7f5ef", line: "rgba(90, 100, 115, 0.28)" },
  dark: { bg: "#1c1d21", line: "rgba(255, 255, 255, 0.08)" },
  "dark-grid": { bg: "#1c1d21", line: "rgba(180, 200, 225, 0.11)" },
};

export function renderCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  doc: VecSketchDocument,
  overlay: RenderOverlayState
): void {
  const vp = doc.viewport;
  const theme = BG_COLORS[doc.background] ?? BG_COLORS.paper;

  // 1. Fill background in screen space
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const dpr = ctx.canvas.width / Math.max(1, width);
  ctx.scale(dpr, dpr);
  ctx.fillStyle = theme.bg;
  ctx.fillRect(0, 0, width, height);

  // 2. Apply infinite canvas world transform
  ctx.translate(width / 2, height / 2);
  ctx.scale(vp.zoom, vp.zoom);
  ctx.rotate(vp.rotation);
  ctx.translate(-vp.x, -vp.y);

  const visibleBBox = getVisibleWorldBBox(vp, width, height);

  // 3. Draw background grid / dots
  if (
    doc.background === "grid" ||
    doc.background === "dot" ||
    doc.background === "dark-grid"
  ) {
    drawInfiniteGrid(ctx, visibleBBox, doc.gridSize || 40, vp.zoom, doc.background, theme.line);
  }

  // 4. Draw origin subtle crosshair so user never gets lost
  drawOriginMarker(ctx, vp.zoom, doc.background.startsWith("dark"));

  // 5. Render visible strokes (viewport culling)
  const strokes = doc.strokes;
  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    if (!bboxesOverlap(s.bbox, visibleBBox)) continue;
    drawStroke(ctx, s, overlay.selectedIds.has(s.id));
  }

  // 6. Active in-progress stroke
  if (overlay.activeStroke) {
    drawStroke(ctx, overlay.activeStroke, false);
  }

  // 7. Selection bounding box
  if (overlay.selectedIds.size > 0) {
    const selectedStrokes = strokes.filter((s) => overlay.selectedIds.has(s.id));
    const selBox = combineBBoxes(selectedStrokes);
    if (selBox) {
      const pad = 8 / vp.zoom;
      ctx.save();
      ctx.strokeStyle = "#3b82f6";
      ctx.lineWidth = 1.5 / vp.zoom;
      ctx.setLineDash([6 / vp.zoom, 4 / vp.zoom]);
      ctx.strokeRect(
        selBox[0] - pad,
        selBox[1] - pad,
        selBox[2] - selBox[0] + pad * 2,
        selBox[3] - selBox[1] + pad * 2
      );
      ctx.restore();
    }
  }

  // 8. Lasso path
  if (overlay.lassoPoints.length > 1) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(overlay.lassoPoints[0].x, overlay.lassoPoints[0].y);
    for (let i = 1; i < overlay.lassoPoints.length; i++) {
      ctx.lineTo(overlay.lassoPoints[i].x, overlay.lassoPoints[i].y);
    }
    ctx.closePath();
    ctx.fillStyle = "rgba(59, 130, 246, 0.12)";
    ctx.fill();
    ctx.strokeStyle = "#3b82f6";
    ctx.lineWidth = 1.5 / vp.zoom;
    ctx.setLineDash([5 / vp.zoom, 4 / vp.zoom]);
    ctx.stroke();
    ctx.restore();
  }

  // 9. Eraser cursor preview
  if (overlay.eraserCursor) {
    const ec = overlay.eraserCursor;
    ctx.save();
    ctx.beginPath();
    ctx.arc(ec.x, ec.y, ec.radius, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(239, 68, 68, 0.85)";
    ctx.fillStyle = "rgba(239, 68, 68, 0.12)";
    ctx.lineWidth = 1.5 / vp.zoom;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

function drawInfiniteGrid(
  ctx: CanvasRenderingContext2D,
  visibleBBox: [number, number, number, number],
  baseGridSize: number,
  zoom: number,
  style: BackgroundStyle,
  color: string
): void {
  // Adaptive step so grid stays readable at extreme zoom levels
  let step = baseGridSize;
  while (step * zoom < 18) step *= 2;
  while (step * zoom > 160) step /= 2;

  const startX = Math.floor(visibleBBox[0] / step) * step;
  const endX = Math.ceil(visibleBBox[2] / step) * step;
  const startY = Math.floor(visibleBBox[1] / step) * step;
  const endY = Math.ceil(visibleBBox[3] / step) * step;

  ctx.save();
  if (style === "dot") {
    ctx.fillStyle = color;
    const r = Math.max(0.9 / zoom, 1.1 / zoom);
    // Guard against excessive dots
    const cols = Math.ceil((endX - startX) / step);
    const rows = Math.ceil((endY - startY) / step);
    if (cols * rows < 12000) {
      for (let x = startX; x <= endX; x += step) {
        for (let y = startY; y <= endY; y += step) {
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  } else {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1 / zoom;
    ctx.beginPath();
    for (let x = startX; x <= endX; x += step) {
      ctx.moveTo(x, startY);
      ctx.lineTo(x, endY);
    }
    for (let y = startY; y <= endY; y += step) {
      ctx.moveTo(startX, y);
      ctx.lineTo(endX, y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawOriginMarker(ctx: CanvasRenderingContext2D, zoom: number, dark: boolean): void {
  const size = 10 / zoom;
  ctx.save();
  ctx.strokeStyle = dark ? "rgba(255,255,255,0.16)" : "rgba(0,0,0,0.14)";
  ctx.lineWidth = 1 / zoom;
  ctx.beginPath();
  ctx.moveTo(-size, 0);
  ctx.lineTo(size, 0);
  ctx.moveTo(0, -size);
  ctx.lineTo(0, size);
  ctx.stroke();
  ctx.restore();
}

/**
 * Draw a single vector stroke with pressure-sensitive smooth curves.
 */
function drawStroke(ctx: CanvasRenderingContext2D, stroke: Stroke, isSelected: boolean): void {
  const pts = stroke.points;
  if (pts.length === 0) return;

  ctx.save();
  ctx.lineCap = stroke.tool === "marker" ? "square" : "round";
  ctx.lineJoin = "round";
  ctx.globalAlpha = stroke.opacity;
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;

  if (isSelected) {
    ctx.shadowColor = "rgba(59, 130, 246, 0.7)";
    ctx.shadowBlur = 8;
  }

  // Single tap dot
  if (pts.length === 1) {
    const r = Math.max(0.5, (stroke.width * getPressureScale(pts[0][2], stroke.tool)) / 2);
    ctx.beginPath();
    ctx.arc(pts[0][0], pts[0][1], r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  // Marker: uniform width single continuous path (prevents alpha overlap banding!)
  if (stroke.tool === "marker") {
    ctx.lineWidth = stroke.width;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) * 0.5;
      const my = (pts[i][1] + pts[i + 1][1]) * 0.5;
      ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last[0], last[1]);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Pen & Pencil: pressure-sensitive smooth quadratic segments
  let prevMidX = pts[0][0];
  let prevMidY = pts[0][1];

  for (let i = 1; i < pts.length; i++) {
    const pPrev = pts[i - 1];
    const pCurr = pts[i];
    const midX = (pPrev[0] + pCurr[0]) * 0.5;
    const midY = (pPrev[1] + pCurr[1]) * 0.5;
    const pressure = (pPrev[2] + pCurr[2]) * 0.5;
    const w = Math.max(0.35, stroke.width * getPressureScale(pressure, stroke.tool));

    ctx.lineWidth = w;
    if (stroke.tool === "pencil") {
      // Pencil modulates opacity subtly with pressure for graphite feel
      ctx.globalAlpha = stroke.opacity * (0.45 + 0.55 * Math.min(1, Math.max(0.1, pressure)));
    }
    ctx.beginPath();
    ctx.moveTo(prevMidX, prevMidY);
    ctx.quadraticCurveTo(pPrev[0], pPrev[1], midX, midY);
    ctx.stroke();

    prevMidX = midX;
    prevMidY = midY;
  }

  // Final tail segment
  const last = pts[pts.length - 1];
  ctx.lineWidth = Math.max(0.35, stroke.width * getPressureScale(last[2], stroke.tool));
  ctx.beginPath();
  ctx.moveTo(prevMidX, prevMidY);
  ctx.lineTo(last[0], last[1]);
  ctx.stroke();

  ctx.restore();
}

function getPressureScale(pressure: number, tool: Stroke["tool"]): number {
  const p = Math.min(1, Math.max(0.05, pressure));
  if (tool === "pencil") {
    return 0.55 + 0.75 * p;
  }
  // Pen: expressive pressure curve
  return 0.35 + 1.15 * Math.pow(p, 0.85);
}

/** Export document strokes to a clean standalone SVG string. */
export function exportDocumentToSVG(doc: VecSketchDocument): string {
  const bbox = combineBBoxes(doc.strokes);
  const pad = 24;
  const minX = bbox ? bbox[0] - pad : -200;
  const minY = bbox ? bbox[1] - pad : -200;
  const width = bbox ? Math.max(100, bbox[2] - bbox[0] + pad * 2) : 400;
  const height = bbox ? Math.max(100, bbox[3] - bbox[1] + pad * 2) : 400;
  const theme = BG_COLORS[doc.background] ?? BG_COLORS.paper;

  const paths: string[] = [];
  for (const s of doc.strokes) {
    if (s.points.length === 0) continue;
    const dParts: string[] = [`M ${s.points[0][0]} ${s.points[0][1]}`];
    if (s.points.length === 1) {
      dParts.push(`L ${s.points[0][0] + 0.01} ${s.points[0][1]}`);
    } else {
      for (let i = 1; i < s.points.length - 1; i++) {
        const mx = ((s.points[i][0] + s.points[i + 1][0]) * 0.5).toFixed(2);
        const my = ((s.points[i][1] + s.points[i + 1][1]) * 0.5).toFixed(2);
        dParts.push(`Q ${s.points[i][0]} ${s.points[i][1]} ${mx} ${my}`);
      }
      const last = s.points[s.points.length - 1];
      dParts.push(`L ${last[0]} ${last[1]}`);
    }
    const linecap = s.tool === "marker" ? "square" : "round";
    paths.push(
      `  <path d="${dParts.join(" ")}" fill="none" stroke="${s.color}" stroke-width="${s.width}" stroke-opacity="${s.opacity}" stroke-linecap="${linecap}" stroke-linejoin="round" />`
    );
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX.toFixed(2)} ${minY.toFixed(2)} ${width.toFixed(2)} ${height.toFixed(2)}" width="${Math.round(width)}" height="${Math.round(height)}">`,
    `  <rect x="${minX.toFixed(2)}" y="${minY.toFixed(2)}" width="${width.toFixed(2)}" height="${height.toFixed(2)}" fill="${theme.bg}" />`,
    ...paths,
    `</svg>`,
  ].join("\n");
}
