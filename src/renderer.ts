import {
  bboxesOverlap,
  combineAllBBoxes,
  combineBBoxes,
  getVisibleWorldBBox,
  Point2D,
  wrapTextLines,
} from "./geometry";
import {
  BackgroundStyle,
  extractLinkTarget,
  getStrokeLayer,
  ImageItem,
  Stroke,
  TextItem,
  VecSketchDocument,
} from "./types";

export interface SelectionTransform {
  dx: number;
  dy: number;
  pivotX: number;
  pivotY: number;
  scale: number;
  rotation: number;
}

export interface RenderOverlayState {
  activeStroke: Stroke | null;
  selectedIds: Set<string>;
  selectionTransform: SelectionTransform | null;
  lassoPoints: Point2D[];
  eraserCursor: { x: number; y: number; radius: number; color?: string } | null;
  textBoxDraft: { x0: number; y0: number; x1: number; y1: number } | null;
  editingTextId: string | null;
  getImageElement: (path: string) => HTMLImageElement | null;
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

  // 4. Draw subtle origin crosshair
  drawOriginMarker(ctx, vp.zoom, doc.background.startsWith("dark"));

  // 5. Render unselected visible strokes, images & texts sorted by layer
  const strokes = doc.strokes;
  const texts = doc.texts ?? [];
  const images = doc.images ?? [];
  const hasSelection = overlay.selectedIds.size > 0;
  const xf = overlay.selectionTransform;
  const activeIsBgFill =
    overlay.activeStroke !== null && getStrokeLayer(overlay.activeStroke) <= 0;

  type DrawEntry =
    | { kind: "stroke"; item: Stroke }
    | { kind: "text"; item: TextItem }
    | { kind: "image"; item: ImageItem };
  const layerBuckets = new Map<number, DrawEntry[]>();

  const pushEntry = (layer: number, entry: DrawEntry) => {
    let bucket = layerBuckets.get(layer);
    if (!bucket) {
      bucket = [];
      layerBuckets.set(layer, bucket);
    }
    bucket.push(entry);
  };

  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    if (hasSelection && overlay.selectedIds.has(img.id)) continue;
    if (!bboxesOverlap(img.bbox, visibleBBox)) continue;
    pushEntry(img.layer ?? 0, { kind: "image", item: img });
  }
  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    if (hasSelection && overlay.selectedIds.has(s.id)) continue;
    if (!bboxesOverlap(s.bbox, visibleBBox)) continue;
    pushEntry(getStrokeLayer(s), { kind: "stroke", item: s });
  }
  for (let i = 0; i < texts.length; i++) {
    const t = texts[i];
    if (overlay.editingTextId && t.id === overlay.editingTextId) continue;
    if (hasSelection && overlay.selectedIds.has(t.id)) continue;
    if (!bboxesOverlap(t.bbox, visibleBBox)) continue;
    pushEntry(t.layer ?? 1, { kind: "text", item: t });
  }

  const sortedLayers = Array.from(layerBuckets.keys()).sort((a, b) => a - b);

  const renderEntry = (entry: DrawEntry) => {
    if (entry.kind === "stroke") drawStroke(ctx, entry.item);
    else if (entry.kind === "text") drawTextItem(ctx, entry.item);
    else drawImageItem(ctx, entry.item, overlay.getImageElement);
  };

  // Draw background layers (layer <= 0)
  for (const l of sortedLayers) {
    if (l > 0) break;
    for (const entry of layerBuckets.get(l)!) {
      renderEntry(entry);
    }
  }

  // If currently drawing a Fill stroke, render it right on top of background layer (under ink!)
  if (activeIsBgFill && overlay.activeStroke) {
    drawStroke(ctx, overlay.activeStroke);
  }

  // Draw normal & foreground layers (layer > 0)
  for (const l of sortedLayers) {
    if (l <= 0) continue;
    for (const entry of layerBuckets.get(l)!) {
      renderEntry(entry);
    }
  }

  // 6. Render selected strokes, images & texts in a single transformed group
  if (hasSelection) {
    ctx.save();
    if (xf) {
      ctx.translate(xf.dx, xf.dy);
      if (xf.scale !== 1 || xf.rotation !== 0) {
        ctx.translate(xf.pivotX, xf.pivotY);
        if (xf.rotation !== 0) ctx.rotate(xf.rotation);
        if (xf.scale !== 1) ctx.scale(xf.scale, xf.scale);
        ctx.translate(-xf.pivotX, -xf.pivotY);
      }
    }
    const selectedStrokes: Stroke[] = [];
    const selectedTexts: TextItem[] = [];
    const selectedImages: ImageItem[] = [];
    const selEntries: { layer: number; entry: DrawEntry }[] = [];

    for (let i = 0; i < images.length; i++) {
      const img = images[i];
      if (!overlay.selectedIds.has(img.id)) continue;
      selectedImages.push(img);
      selEntries.push({ layer: img.layer ?? 0, entry: { kind: "image", item: img } });
    }
    for (let i = 0; i < strokes.length; i++) {
      const s = strokes[i];
      if (!overlay.selectedIds.has(s.id)) continue;
      selectedStrokes.push(s);
      selEntries.push({ layer: getStrokeLayer(s), entry: { kind: "stroke", item: s } });
    }
    for (let i = 0; i < texts.length; i++) {
      const t = texts[i];
      if (overlay.editingTextId && t.id === overlay.editingTextId) continue;
      if (!overlay.selectedIds.has(t.id)) continue;
      selectedTexts.push(t);
      selEntries.push({ layer: t.layer ?? 1, entry: { kind: "text", item: t } });
    }
    selEntries.sort((a, b) => a.layer - b.layer);
    for (const e of selEntries) {
      renderEntry(e.entry);
    }

    const selBox = combineAllBBoxes([
      ...selectedStrokes.map((s) => s.bbox),
      ...selectedTexts.map((t) => t.bbox),
      ...selectedImages.map((im) => im.bbox),
    ]);
    if (selBox) {
      const invScale = 1 / (vp.zoom * (xf ? Math.max(0.05, xf.scale) : 1));
      const pad = 10 * invScale;
      const rx = selBox[0] - pad;
      const ry = selBox[1] - pad;
      const rw = selBox[2] - selBox[0] + pad * 2;
      const rh = selBox[3] - selBox[1] + pad * 2;

      ctx.fillStyle = "rgba(59, 130, 246, 0.05)";
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = "#3b82f6";
      ctx.lineWidth = 1.5 * invScale;
      ctx.setLineDash([6 * invScale, 4 * invScale]);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.setLineDash([]);

      const hr = 6.5 * invScale;
      const corners: [number, number][] = [
        [rx, ry],
        [rx + rw, ry],
        [rx + rw, ry + rh],
        [rx, ry + rh],
      ];
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#2563eb";
      ctx.lineWidth = 2 * invScale;
      for (const [cx, cy] of corners) {
        ctx.beginPath();
        ctx.arc(cx, cy, hr, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      const rotX = rx + rw / 2;
      const rotStemY = ry - 24 * invScale;
      ctx.beginPath();
      ctx.moveTo(rotX, ry);
      ctx.lineTo(rotX, rotStemY);
      ctx.stroke();

      ctx.fillStyle = "#3b82f6";
      ctx.beginPath();
      ctx.arc(rotX, rotStemY, 6 * invScale, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5 * invScale;
      ctx.stroke();

      if (
        selectedStrokes.length === 1 &&
        selectedTexts.length === 0 &&
        selectedImages.length === 0 &&
        selectedStrokes[0].tool !== "fill" &&
        selectedStrokes[0].points.length >= 2
      ) {
        const pts = selectedStrokes[0].points;
        const startPt = pts[0];
        const endPt = pts[pts.length - 1];
        const er = 7.5 * invScale;
        for (const ep of [startPt, endPt]) {
          ctx.fillStyle = "#10b981";
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 2 * invScale;
          ctx.beginPath();
          ctx.arc(ep[0], ep[1], er, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  // 7. Active in-progress non-fill stroke (rendered on top)
  if (overlay.activeStroke && !activeIsBgFill) {
    drawStroke(ctx, overlay.activeStroke);
  }

  // 7b. PowerPoint-style Text Box drag draft rectangle
  if (overlay.textBoxDraft) {
    const d = overlay.textBoxDraft;
    const rx = Math.min(d.x0, d.x1);
    const ry = Math.min(d.y0, d.y1);
    const rw = Math.abs(d.x1 - d.x0);
    const rh = Math.abs(d.y1 - d.y0);
    ctx.save();
    ctx.fillStyle = "rgba(59, 130, 246, 0.08)";
    ctx.fillRect(rx, ry, rw, rh);
    ctx.strokeStyle = "#2563eb";
    ctx.lineWidth = 1.5 / vp.zoom;
    ctx.setLineDash([5 / vp.zoom, 4 / vp.zoom]);
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.restore();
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

  // 9. Eraser / Nudge cursor preview
  if (overlay.eraserCursor) {
    const ec = overlay.eraserCursor;
    const isBlue = ec.color === "nudge";
    ctx.save();
    ctx.beginPath();
    ctx.arc(ec.x, ec.y, ec.radius, 0, Math.PI * 2);
    ctx.strokeStyle = isBlue ? "rgba(59, 130, 246, 0.85)" : "rgba(239, 68, 68, 0.85)";
    ctx.fillStyle = isBlue ? "rgba(59, 130, 246, 0.12)" : "rgba(239, 68, 68, 0.12)";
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
 * Draw a single vector stroke using 1-pass variable-width ribbon polygon fill.
 * Eliminates translucent segment overlap dots (especially on Pencil) and is much faster!
 */
function drawStroke(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
  const pts = stroke.points;
  const n = pts.length;
  if (n === 0) return;

  const sens =
    stroke.pressureSensitivity !== undefined
      ? stroke.pressureSensitivity
      : stroke.tool === "marker"
        ? 0.15
        : 0.7;

  ctx.save();
  ctx.globalAlpha = stroke.opacity;
  ctx.fillStyle = stroke.color;
  ctx.strokeStyle = stroke.color;

  // Concepts-style Fill tool: smooth closed polygon with evenodd fill
  if (stroke.tool === "fill") {
    if (n < 3) {
      ctx.restore();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < n - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) * 0.5;
      const my = (pts[i][1] + pts[i + 1][1]) * 0.5;
      ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
    }
    ctx.lineTo(pts[n - 1][0], pts[n - 1][1]);
    ctx.closePath();
    ctx.fill("evenodd");
    ctx.restore();
    return;
  }

  // Single dot
  if (n === 1) {
    const r = Math.max(0.3, (stroke.width * getPressureScale(pts[0][2], sens)) * 0.5);
    ctx.beginPath();
    ctx.arc(pts[0][0], pts[0][1], r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  // Constant width (marker, sharp shape, or pressureSensitivity === 0)
  if (stroke.tool === "marker" || stroke.sharpCorners || sens <= 0.02) {
    ctx.lineCap = stroke.sharpCorners
      ? "square"
      : stroke.tool === "marker"
        ? "square"
        : "round";
    ctx.lineJoin = stroke.sharpCorners ? "miter" : "round";
    ctx.lineWidth = stroke.width;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    if (stroke.sharpCorners) {
      for (let i = 1; i < n; i++) {
        ctx.lineTo(pts[i][0], pts[i][1]);
      }
      // Close cleanly if first & last points match (e.g. rectangle)
      if (
        n >= 4 &&
        Math.hypot(pts[0][0] - pts[n - 1][0], pts[0][1] - pts[n - 1][1]) < 0.5
      ) {
        ctx.closePath();
      }
    } else {
      for (let i = 1; i < n - 1; i++) {
        const mx = (pts[i][0] + pts[i + 1][0]) * 0.5;
        const my = (pts[i][1] + pts[i + 1][1]) * 0.5;
        ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
      }
      ctx.lineTo(pts[n - 1][0], pts[n - 1][1]);
    }
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Variable-width 1-pass filled ribbon polygon (Pen & Pencil)
  const leftX = new Float64Array(n);
  const leftY = new Float64Array(n);
  const rightX = new Float64Array(n);
  const rightY = new Float64Array(n);
  const radii = new Float64Array(n);

  let lastNx = 0;
  let lastNy = 1;

  for (let i = 0; i < n; i++) {
    const prev = pts[i > 0 ? i - 1 : 0];
    const next = pts[i < n - 1 ? i + 1 : n - 1];
    const tx = next[0] - prev[0];
    const ty = next[1] - prev[1];
    const len = Math.hypot(tx, ty);
    if (len > 1e-5) {
      lastNx = -ty / len;
      lastNy = tx / len;
    }
    const r = Math.max(0.25, stroke.width * getPressureScale(pts[i][2], sens) * 0.5);
    radii[i] = r;
    leftX[i] = pts[i][0] + lastNx * r;
    leftY[i] = pts[i][1] + lastNy * r;
    rightX[i] = pts[i][0] - lastNx * r;
    rightY[i] = pts[i][1] - lastNy * r;
  }

  ctx.beginPath();
  // Start cap (outer semicircle around pts[0]: right -> back -> left)
  const startAngle = Math.atan2(leftY[0] - pts[0][1], leftX[0] - pts[0][0]);
  ctx.arc(pts[0][0], pts[0][1], radii[0], startAngle + Math.PI, startAngle, true);

  // Left outline forward
  for (let i = 1; i < n - 1; i++) {
    const mx = (leftX[i] + leftX[i + 1]) * 0.5;
    const my = (leftY[i] + leftY[i + 1]) * 0.5;
    ctx.quadraticCurveTo(leftX[i], leftY[i], mx, my);
  }
  ctx.lineTo(leftX[n - 1], leftY[n - 1]);

  // End cap (outer semicircle around pts[n-1]: left -> front -> right)
  const endAngle = Math.atan2(leftY[n - 1] - pts[n - 1][1], leftX[n - 1] - pts[n - 1][0]);
  ctx.arc(pts[n - 1][0], pts[n - 1][1], radii[n - 1], endAngle, endAngle + Math.PI, true);

  // Right outline backward
  for (let i = n - 2; i > 0; i--) {
    const mx = (rightX[i] + rightX[i - 1]) * 0.5;
    const my = (rightY[i] + rightY[i - 1]) * 0.5;
    ctx.quadraticCurveTo(rightX[i], rightY[i], mx, my);
  }
  ctx.lineTo(rightX[0], rightY[0]);
  ctx.closePath();
  ctx.fill();

  ctx.restore();
}

function drawTextItem(ctx: CanvasRenderingContext2D, item: TextItem): void {
  const lines = wrapTextLines(item.text, item.fontSize, item.width);
  const isLink = extractLinkTarget(item.text) !== null;
  const lineH = item.fontSize * 1.35;

  ctx.save();
  ctx.translate(item.x, item.y);
  if (item.rotation) {
    ctx.rotate(item.rotation);
  }
  ctx.font = `${item.fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Kaku Gothic ProN", "Yu Gothic", sans-serif`;
  ctx.textBaseline = "top";
  ctx.fillStyle = isLink ? "#2563eb" : item.color;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const y = i * lineH;
    ctx.fillText(line, 0, y);
    if (isLink && line.trim().length > 0) {
      const m = ctx.measureText(line);
      ctx.strokeStyle = "#2563eb";
      ctx.lineWidth = Math.max(1, item.fontSize * 0.06);
      ctx.beginPath();
      ctx.moveTo(0, y + item.fontSize * 1.08);
      ctx.lineTo(m.width, y + item.fontSize * 1.08);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawImageItem(
  ctx: CanvasRenderingContext2D,
  item: ImageItem,
  getImageElement: (path: string) => HTMLImageElement | null
): void {
  ctx.save();
  const cx = item.x + item.width * 0.5;
  const cy = item.y + item.height * 0.5;
  if (item.rotation) {
    ctx.translate(cx, cy);
    ctx.rotate(item.rotation);
    ctx.translate(-cx, -cy);
  }

  const img = getImageElement(item.path);
  if (img && img.complete && img.naturalWidth > 0) {
    ctx.drawImage(img, item.x, item.y, item.width, item.height);
  } else {
    ctx.fillStyle = "rgba(148, 163, 184, 0.22)";
    ctx.fillRect(item.x, item.y, item.width, item.height);
    ctx.strokeStyle = "rgba(148, 163, 184, 0.6)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(item.x, item.y, item.width, item.height);
  }
  ctx.restore();
}

function getPressureScale(pressure: number, sensitivity: number): number {
  const p = Math.min(1, Math.max(0.05, pressure));
  const s = Math.min(1, Math.max(0, sensitivity));
  // At sensitivity = 0 => 1.0 (uniform). At sensitivity = 1 => 0.25 .. 1.65
  const pressureCurve = 0.25 + 1.4 * Math.pow(p, 0.85);
  return 1 - s + s * pressureCurve;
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

  const sortedForSvg = [...doc.strokes].sort(
    (a, b) => getStrokeLayer(a) - getStrokeLayer(b)
  );
  const paths: string[] = [];
  for (const s of sortedForSvg) {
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
    if (s.tool === "fill") {
      dParts.push("Z");
      paths.push(
        `  <path d="${dParts.join(" ")}" fill="${s.color}" fill-opacity="${s.opacity}" fill-rule="evenodd" stroke="none" />`
      );
    } else {
      const linecap = s.tool === "marker" ? "square" : "round";
      paths.push(
        `  <path d="${dParts.join(" ")}" fill="none" stroke="${s.color}" stroke-width="${s.width}" stroke-opacity="${s.opacity}" stroke-linecap="${linecap}" stroke-linejoin="round" />`
      );
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX.toFixed(2)} ${minY.toFixed(2)} ${width.toFixed(2)} ${height.toFixed(2)}" width="${Math.round(width)}" height="${Math.round(height)}">`,
    `  <rect x="${minX.toFixed(2)}" y="${minY.toFixed(2)}" width="${width.toFixed(2)}" height="${height.toFixed(2)}" fill="${theme.bg}" />`,
    ...paths,
    `</svg>`,
  ].join("\n");
}
