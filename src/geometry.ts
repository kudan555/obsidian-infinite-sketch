import { BBox, generateId, Stroke, StrokePoint, Viewport } from "./types";

export interface Point2D {
  x: number;
  y: number;
}

export function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Convert screen coordinates (relative to canvas top-left, in CSS pixels)
 * to infinite world coordinates.
 */
export function screenToWorld(
  sx: number,
  sy: number,
  viewport: Viewport,
  canvasWidth: number,
  canvasHeight: number
): Point2D {
  const cx = canvasWidth / 2;
  const cy = canvasHeight / 2;
  const dx = (sx - cx) / viewport.zoom;
  const dy = (sy - cy) / viewport.zoom;
  const cos = Math.cos(-viewport.rotation);
  const sin = Math.sin(-viewport.rotation);
  return {
    x: viewport.x + dx * cos - dy * sin,
    y: viewport.y + dx * sin + dy * cos,
  };
}

/**
 * Convert world coordinates to screen coordinates (CSS pixels).
 */
export function worldToScreen(
  wx: number,
  wy: number,
  viewport: Viewport,
  canvasWidth: number,
  canvasHeight: number
): Point2D {
  const cx = canvasWidth / 2;
  const cy = canvasHeight / 2;
  const dx = wx - viewport.x;
  const dy = wy - viewport.y;
  const cos = Math.cos(viewport.rotation);
  const sin = Math.sin(viewport.rotation);
  return {
    x: cx + (dx * cos - dy * sin) * viewport.zoom,
    y: cy + (dx * sin + dy * cos) * viewport.zoom,
  };
}

/** Compute axis-aligned bounding box of a stroke in world coordinates. */
export function computeBBox(points: StrokePoint[], pad = 0): BBox {
  if (points.length === 0) return [0, 0, 0, 0];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const x = points[i][0];
    const y = points[i][1];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [round2(minX - pad), round2(minY - pad), round2(maxX + pad), round2(maxY + pad)];
}

/** Compute visible world bounding box for fast viewport culling. */
export function getVisibleWorldBBox(
  viewport: Viewport,
  canvasWidth: number,
  canvasHeight: number
): BBox {
  const corners = [
    screenToWorld(0, 0, viewport, canvasWidth, canvasHeight),
    screenToWorld(canvasWidth, 0, viewport, canvasWidth, canvasHeight),
    screenToWorld(canvasWidth, canvasHeight, viewport, canvasWidth, canvasHeight),
    screenToWorld(0, canvasHeight, viewport, canvasWidth, canvasHeight),
  ];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of corners) {
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.x > maxX) maxX = c.x;
    if (c.y > maxY) maxY = c.y;
  }
  return [minX, minY, maxX, maxY];
}

export function bboxesOverlap(a: BBox, b: BBox): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

export function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  const ex = px - projX;
  const ey = py - projY;
  return ex * ex + ey * ey;
}

/**
 * Slice (partially erase) a stroke by removing any portion inside the eraser circle
 * (cx, cy, radius). Returns null if the stroke was untouched, or an array of 0..N
 * remaining sub-strokes if it was modified/erased.
 */
export function sliceStrokeByCircle(
  stroke: Stroke,
  cx: number,
  cy: number,
  radius: number
): Stroke[] | null {
  const r = Math.max(0.5, radius);
  const [minX, minY, maxX, maxY] = stroke.bbox;
  if (cx + r < minX || cx - r > maxX || cy + r < minY || cy - r > maxY) {
    return null;
  }

  const pts = stroke.points;
  if (pts.length === 0) return null;
  const rSq = r * r;

  // Single point stroke
  if (pts.length === 1) {
    const dx = pts[0][0] - cx;
    const dy = pts[0][1] - cy;
    return dx * dx + dy * dy <= rSq ? [] : null;
  }

  let touched = false;
  const segments: StrokePoint[][] = [];
  let current: StrokePoint[] = [];

  const isInside = (p: StrokePoint): boolean => {
    const dx = p[0] - cx;
    const dy = p[1] - cy;
    return dx * dx + dy * dy <= rSq;
  };

  const lerpPoint = (a: StrokePoint, b: StrokePoint, t: number): StrokePoint => [
    round2(a[0] + (b[0] - a[0]) * t),
    round2(a[1] + (b[1] - a[1]) * t),
    round2(a[2] + (b[2] - a[2]) * t),
  ];

  // Solve |a + t*(b-a) - c|^2 = r^2 for t in [0, 1]
  const segmentCircleIntersections = (a: StrokePoint, b: StrokePoint): number[] => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const fx = a[0] - cx;
    const fy = a[1] - cy;
    const A = dx * dx + dy * dy;
    if (A < 1e-9) return [];
    const B = 2 * (fx * dx + fy * dy);
    const C = fx * fx + fy * fy - rSq;
    const disc = B * B - 4 * A * C;
    if (disc < 0) return [];
    const sqrtD = Math.sqrt(disc);
    const t1 = (-B - sqrtD) / (2 * A);
    const t2 = (-B + sqrtD) / (2 * A);
    const res: number[] = [];
    if (t1 > 0 && t1 < 1) res.push(t1);
    if (t2 > 0 && t2 < 1 && Math.abs(t2 - t1) > 1e-6) res.push(t2);
    return res.sort((u, v) => u - v);
  };

  const firstInside = isInside(pts[0]);
  if (!firstInside) {
    current.push(pts[0]);
  } else {
    touched = true;
  }

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const aIn = isInside(a);
    const bIn = isInside(b);

    if (aIn && bIn) {
      touched = true;
      continue;
    }

    const ts = segmentCircleIntersections(a, b);
    if (!aIn && !bIn) {
      if (ts.length === 2) {
        // Segment passes straight through the eraser circle
        touched = true;
        current.push(lerpPoint(a, b, ts[0]));
        if (current.length >= 2) segments.push(current);
        current = [lerpPoint(a, b, ts[1]), b];
      } else {
        current.push(b);
      }
    } else if (!aIn && bIn) {
      // Entering the circle
      touched = true;
      if (ts.length >= 1) {
        current.push(lerpPoint(a, b, ts[0]));
      }
      if (current.length >= 2) segments.push(current);
      current = [];
    } else if (aIn && !bIn) {
      // Exiting the circle
      touched = true;
      const exitT = ts.length > 0 ? ts[ts.length - 1] : 0;
      current = [lerpPoint(a, b, exitT), b];
    }
  }

  if (current.length >= 2) {
    segments.push(current);
  }

  if (!touched) return null;

  return segments.map((segPts) => ({
    ...stroke,
    id: generateId(),
    points: segPts,
    bbox: computeBBox(segPts, stroke.width),
  }));
}

/** Ray-casting point-in-polygon check. */
export function pointInPolygon(px: number, py: number, poly: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** True if any point of the stroke lies inside the lasso polygon. */
export function strokeSelectedByLasso(stroke: Stroke, lasso: Point2D[]): boolean {
  if (lasso.length < 3) return false;
  let lMinX = Infinity,
    lMinY = Infinity,
    lMaxX = -Infinity,
    lMaxY = -Infinity;
  for (const p of lasso) {
    if (p.x < lMinX) lMinX = p.x;
    if (p.y < lMinY) lMinY = p.y;
    if (p.x > lMaxX) lMaxX = p.x;
    if (p.y > lMaxY) lMaxY = p.y;
  }
  if (!bboxesOverlap(stroke.bbox, [lMinX, lMinY, lMaxX, lMaxY])) {
    return false;
  }
  for (let i = 0; i < stroke.points.length; i++) {
    if (pointInPolygon(stroke.points[i][0], stroke.points[i][1], lasso)) {
      return true;
    }
  }
  return false;
}

/** Compute combined bounding box for a set of strokes. */
export function combineBBoxes(strokes: Stroke[]): BBox | null {
  if (strokes.length === 0) return null;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const s of strokes) {
    if (s.bbox[0] < minX) minX = s.bbox[0];
    if (s.bbox[1] < minY) minY = s.bbox[1];
    if (s.bbox[2] > maxX) maxX = s.bbox[2];
    if (s.bbox[3] > maxY) maxY = s.bbox[3];
  }
  return [minX, minY, maxX, maxY];
}

/** Light distance-based point simplification to keep files compact. */
export function simplifyPoints(points: StrokePoint[], minDist: number): StrokePoint[] {
  if (points.length <= 2 || minDist <= 0.05) {
    return points.map((p) => [round2(p[0]), round2(p[1]), round2(p[2])]);
  }
  const minDistSq = minDist * minDist;
  const result: StrokePoint[] = [
    [round2(points[0][0]), round2(points[0][1]), round2(points[0][2])],
  ];
  let last = points[0];
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const dx = p[0] - last[0];
    const dy = p[1] - last[1];
    if (dx * dx + dy * dy >= minDistSq) {
      result.push([round2(p[0]), round2(p[1]), round2(p[2])]);
      last = p;
    }
  }
  const end = points[points.length - 1];
  result.push([round2(end[0]), round2(end[1]), round2(end[2])]);
  return result;
}
