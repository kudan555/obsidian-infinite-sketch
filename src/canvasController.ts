import {
  combineBBoxes,
  computeBBox,
  Point2D,
  round2,
  screenToWorld,
  simplifyPoints,
  sliceStrokeByCircle,
  strokeSelectedByLasso,
} from "./geometry";
import {
  cloneStroke,
  createAddStrokesCommand,
  createModifyStrokesCommand,
  createRemoveStrokesCommand,
  createSnapshotReplaceCommand,
  HistoryManager,
} from "./history";
import { renderCanvas } from "./renderer";
import {
  BackgroundStyle,
  BrushType,
  generateId,
  InfiniteSketchSettings,
  Stroke,
  StrokePoint,
  ToolSlot,
  VecSketchDocument,
  Viewport,
} from "./types";

interface ActiveTouch {
  id: number;
  x: number;
  y: number;
  startX: number;
  startY: number;
  startTime: number;
}

export interface ControllerCallbacks {
  onDocumentChanged: () => void;
  onSelectionChanged: (selectedCount: number) => void;
  onViewportChanged: (viewport: Viewport) => void;
  onHistoryChanged: (canUndo: boolean, canRedo: boolean) => void;
  onToolIndexShortcut: (index: number) => void;
  onShowToast?: (message: string) => void;
}

export class CanvasController {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private doc: VecSketchDocument;
  private settings: InfiniteSketchSettings;
  private history = new HistoryManager();
  private callbacks: ControllerCallbacks;

  private activeTool: ToolSlot;
  private palmRejection: boolean;

  private width = 1;
  private height = 1;
  private rafId: number | null = null;
  private needsRender = true;

  // Drawing / interaction state
  private activeStroke: Stroke | null = null;
  private smoothX = 0;
  private smoothY = 0;
  private smoothP = 0.5;
  private activePointerId: number | null = null;
  private selectedIds = new Set<string>();
  private lassoPoints: Point2D[] = [];
  private eraserCursor: { x: number; y: number; radius: number } | null = null;
  private eraserBeforeSnapshot: Stroke[] | null = null;
  private eraserModified = false;

  // Zero-allocation selection dragging state
  private isDraggingSelection = false;
  private selectionDragStartWorld: Point2D | null = null;
  private selectionDragOffset: Point2D | null = null;

  // Panning (mouse / single-finger touch when palm rejection ON)
  private isPanning = false;
  private panLastScreen: Point2D | null = null;
  private spacePressed = false;

  // Multi-touch gesture tracking
  private touches = new Map<number, ActiveTouch>();
  private maxConcurrentTouches = 0;
  private gestureStartTime = 0;
  private gestureMoved = false;
  private pinchPrevCenter: Point2D | null = null;
  private pinchPrevDist = 0;
  private pinchPrevAngle = 0;

  private resizeObserver: ResizeObserver;
  private boundKeyDown: (e: KeyboardEvent) => void;
  private boundKeyUp: (e: KeyboardEvent) => void;
  private boundPointerDown: (e: PointerEvent) => void;
  private boundPointerMove: (e: PointerEvent) => void;
  private boundPointerUp: (e: PointerEvent) => void;
  private boundPointerCancel: (e: PointerEvent) => void;
  private boundWheel: (e: WheelEvent) => void;
  private boundContextMenu: (e: MouseEvent) => void;

  constructor(
    canvas: HTMLCanvasElement,
    doc: VecSketchDocument,
    initialTool: ToolSlot,
    settings: InfiniteSketchSettings,
    callbacks: ControllerCallbacks
  ) {
    this.canvas = canvas;
    const ctx =
      canvas.getContext("2d", { desynchronized: true, alpha: false }) ??
      canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Failed to acquire 2D canvas context");
    }
    this.ctx = ctx;
    this.doc = doc;
    this.activeTool = initialTool;
    this.settings = settings;
    this.palmRejection = settings.palmRejection;
    this.callbacks = callbacks;

    this.boundPointerDown = (e) => this.onPointerDown(e);
    this.boundPointerMove = (e) => this.onPointerMove(e);
    this.boundPointerUp = (e) => this.onPointerUp(e);
    this.boundPointerCancel = (e) => this.onPointerCancel(e);
    this.boundWheel = (e) => this.onWheel(e);
    this.boundContextMenu = (e) => e.preventDefault();
    this.boundKeyDown = (e) => this.onKeyDown(e);
    this.boundKeyUp = (e) => this.onKeyUp(e);

    canvas.addEventListener("pointerdown", this.boundPointerDown);
    canvas.addEventListener("pointermove", this.boundPointerMove);
    canvas.addEventListener("pointerup", this.boundPointerUp);
    canvas.addEventListener("pointercancel", this.boundPointerCancel);
    canvas.addEventListener("wheel", this.boundWheel, { passive: false });
    canvas.addEventListener("contextmenu", this.boundContextMenu);
    window.addEventListener("keydown", this.boundKeyDown);
    window.addEventListener("keyup", this.boundKeyUp);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    if (canvas.parentElement) {
      this.resizeObserver.observe(canvas.parentElement);
    }
    this.handleResize();
    this.startLoop();
  }

  destroy(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.resizeObserver.disconnect();
    this.canvas.removeEventListener("pointerdown", this.boundPointerDown);
    this.canvas.removeEventListener("pointermove", this.boundPointerMove);
    this.canvas.removeEventListener("pointerup", this.boundPointerUp);
    this.canvas.removeEventListener("pointercancel", this.boundPointerCancel);
    this.canvas.removeEventListener("wheel", this.boundWheel);
    this.canvas.removeEventListener("contextmenu", this.boundContextMenu);
    window.removeEventListener("keydown", this.boundKeyDown);
    window.removeEventListener("keyup", this.boundKeyUp);
  }

  setDocument(doc: VecSketchDocument): void {
    this.doc = doc;
    this.history.clear();
    this.selectedIds.clear();
    this.selectionDragOffset = null;
    this.activeStroke = null;
    this.lassoPoints = [];
    this.callbacks.onSelectionChanged(0);
    this.callbacks.onHistoryChanged(false, false);
    this.callbacks.onViewportChanged(this.doc.viewport);
    this.requestRender();
  }

  getDocument(): VecSketchDocument {
    return this.doc;
  }

  setActiveTool(tool: ToolSlot): void {
    this.activeTool = tool;
    if (tool.kind !== "lasso" && this.selectedIds.size > 0) {
      this.clearSelection();
    }
    this.eraserCursor = null;
    this.requestRender();
  }

  setPalmRejection(enabled: boolean): void {
    this.palmRejection = enabled;
  }

  getPalmRejection(): boolean {
    return this.palmRejection;
  }

  setBackground(bg: BackgroundStyle): void {
    this.doc.background = bg;
    this.callbacks.onDocumentChanged();
    this.requestRender();
  }

  cycleBackground(): BackgroundStyle {
    const order: BackgroundStyle[] = ["paper", "grid", "dot", "dark", "dark-grid"];
    const next = order[(order.indexOf(this.doc.background) + 1) % order.length];
    this.setBackground(next);
    return next;
  }

  requestRender(): void {
    this.needsRender = true;
  }

  private startLoop(): void {
    const tick = () => {
      if (this.needsRender) {
        this.needsRender = false;
        renderCanvas(this.ctx, this.width, this.height, this.doc, {
          activeStroke: this.activeStroke,
          selectedIds: this.selectedIds,
          selectionDragOffset: this.selectionDragOffset,
          lassoPoints: this.lassoPoints,
          eraserCursor: this.eraserCursor,
        });
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  handleResize(): void {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.width = w;
    this.height = h;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.requestRender();
  }

  private getCanvasLocalPos(e: PointerEvent | WheelEvent): Point2D {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  }

  // ---- Pointer / Touch / Stylus Handling ----

  private onPointerDown(e: PointerEvent): void {
    e.preventDefault();
    e.stopPropagation();
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable
    }

    const pos = this.getCanvasLocalPos(e);

    // Track touch pointers for multi-touch pan/zoom/rotate & 2/3-finger tap undo/redo
    if (e.pointerType === "touch") {
      if (this.touches.size === 0) {
        this.maxConcurrentTouches = 0;
        this.gestureStartTime = performance.now();
        this.gestureMoved = false;
      }
      this.touches.set(e.pointerId, {
        id: e.pointerId,
        x: pos.x,
        y: pos.y,
        startX: pos.x,
        startY: pos.y,
        startTime: performance.now(),
      });
      this.maxConcurrentTouches = Math.max(this.maxConcurrentTouches, this.touches.size);

      if (this.touches.size >= 2) {
        this.cancelActiveDrawing();
        this.isPanning = false;
        this.initPinchState();
        return;
      }

      if (this.palmRejection) {
        this.isPanning = true;
        this.panLastScreen = pos;
        return;
      }
    }

    if (
      e.pointerType === "mouse" &&
      (e.button === 1 || e.button === 2 || (e.button === 0 && this.spacePressed))
    ) {
      this.isPanning = true;
      this.panLastScreen = pos;
      return;
    }

    if (e.button !== 0 && e.pointerType !== "touch") {
      return;
    }

    this.activePointerId = e.pointerId;
    const world = screenToWorld(pos.x, pos.y, this.doc.viewport, this.width, this.height);

    if (this.activeTool.kind === "eraser") {
      this.eraserBeforeSnapshot = this.doc.strokes.map(cloneStroke);
      this.eraserModified = false;
      this.applyEraserAt(world);
      this.requestRender();
      return;
    }

    if (this.activeTool.kind === "lasso") {
      if (this.selectedIds.size > 0 && this.isPointInSelectionBBox(world)) {
        this.isDraggingSelection = true;
        this.selectionDragStartWorld = world;
        this.selectionDragOffset = { x: 0, y: 0 };
        return;
      }
      this.clearSelection();
      this.lassoPoints = [world];
      this.requestRender();
      return;
    }

    // Brush drawing (pen / pencil / marker)
    const pressure = this.extractPressure(e);
    this.smoothX = world.x;
    this.smoothY = world.y;
    this.smoothP = pressure;

    const pt: StrokePoint = [round2(world.x), round2(world.y), round2(pressure)];
    this.activeStroke = {
      id: generateId(),
      tool: this.activeTool.kind as BrushType,
      color: this.activeTool.color,
      width: this.activeTool.width,
      opacity: this.activeTool.opacity,
      pressureSensitivity: this.activeTool.pressureSensitivity,
      points: [pt],
      bbox: computeBBox([pt], this.activeTool.width),
    };
    this.requestRender();
  }

  private onPointerMove(e: PointerEvent): void {
    e.stopPropagation();
    const pos = this.getCanvasLocalPos(e);

    if (e.pointerType === "touch" && this.touches.has(e.pointerId)) {
      const t = this.touches.get(e.pointerId)!;
      t.x = pos.x;
      t.y = pos.y;
      if (Math.hypot(t.x - t.startX, t.y - t.startY) > 10) {
        this.gestureMoved = true;
      }

      if (this.touches.size >= 2) {
        this.updatePinchGesture();
        return;
      }
    }

    if (this.isPanning && this.panLastScreen) {
      const dx = pos.x - this.panLastScreen.x;
      const dy = pos.y - this.panLastScreen.y;
      this.panByScreenDelta(dx, dy);
      this.panLastScreen = pos;
      return;
    }

    if (this.activePointerId === null && this.activeTool.kind === "eraser") {
      const world = screenToWorld(pos.x, pos.y, this.doc.viewport, this.width, this.height);
      this.eraserCursor = {
        x: world.x,
        y: world.y,
        radius: this.activeTool.width / this.doc.viewport.zoom,
      };
      this.requestRender();
      return;
    }

    if (this.activePointerId !== e.pointerId) return;

    const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [e];
    const batch = events.length > 0 ? events : [e];

    if (this.activeTool.kind === "eraser") {
      for (const ev of batch) {
        const p = this.getCanvasLocalPos(ev);
        const w = screenToWorld(p.x, p.y, this.doc.viewport, this.width, this.height);
        this.applyEraserAt(w);
      }
      this.requestRender();
      return;
    }

    if (this.activeTool.kind === "lasso") {
      const world = screenToWorld(pos.x, pos.y, this.doc.viewport, this.width, this.height);
      if (this.isDraggingSelection && this.selectionDragStartWorld) {
        // Zero-allocation drag: just update offset!
        this.selectionDragOffset = {
          x: world.x - this.selectionDragStartWorld.x,
          y: world.y - this.selectionDragStartWorld.y,
        };
        this.requestRender();
        return;
      }
      const last = this.lassoPoints[this.lassoPoints.length - 1];
      if (!last || Math.hypot(world.x - last.x, world.y - last.y) > 4 / this.doc.viewport.zoom) {
        this.lassoPoints.push(world);
        this.requestRender();
      }
      return;
    }

    if (this.activeStroke) {
      const smoothing = Math.min(1, Math.max(0, this.activeTool.smoothing));
      // smoothing = 0 => alpha = 1 (raw input); smoothing = 1 => alpha = 0.16 (strong smoothing)
      const alpha = 1 - smoothing * 0.84;
      const minStep = (0.35 + smoothing * 1.1) / this.doc.viewport.zoom;

      for (const ev of batch) {
        const p = this.getCanvasLocalPos(ev);
        const w = screenToWorld(p.x, p.y, this.doc.viewport, this.width, this.height);
        const rawP = this.extractPressure(ev);

        this.smoothX += (w.x - this.smoothX) * alpha;
        this.smoothY += (w.y - this.smoothY) * alpha;
        this.smoothP += (rawP - this.smoothP) * Math.max(0.35, alpha);

        const pts = this.activeStroke.points;
        const prev = pts[pts.length - 1];
        if (!prev || Math.hypot(this.smoothX - prev[0], this.smoothY - prev[1]) >= minStep) {
          pts.push([round2(this.smoothX), round2(this.smoothY), round2(this.smoothP)]);
        }
      }
      this.requestRender();
    }
  }

  private onPointerUp(e: PointerEvent): void {
    e.stopPropagation();
    if (e.pointerType === "touch") {
      this.touches.delete(e.pointerId);
      if (this.touches.size === 0) {
        const elapsed = performance.now() - this.gestureStartTime;
        if (this.settings.twoFingerUndo && !this.gestureMoved && elapsed < 280) {
          if (this.maxConcurrentTouches === 2) {
            this.undo();
            this.callbacks.onShowToast?.("元に戻す (Undo)");
          } else if (this.maxConcurrentTouches === 3) {
            this.redo();
            this.callbacks.onShowToast?.("やり直す (Redo)");
          }
        }
        this.pinchPrevCenter = null;
        this.maxConcurrentTouches = 0;
      } else if (this.touches.size === 1) {
        this.pinchPrevCenter = null;
        if (this.palmRejection) {
          const remaining = Array.from(this.touches.values())[0];
          this.isPanning = true;
          this.panLastScreen = { x: remaining.x, y: remaining.y };
        }
      }
    }

    if (this.isPanning && this.touches.size === 0) {
      this.isPanning = false;
      this.panLastScreen = null;
    }

    if (this.activePointerId !== e.pointerId) return;
    this.activePointerId = null;

    if (this.activeTool.kind === "eraser") {
      this.eraserCursor = null;
      if (this.eraserModified && this.eraserBeforeSnapshot) {
        this.history.push(
          createSnapshotReplaceCommand(this.eraserBeforeSnapshot, this.doc.strokes)
        );
        this.notifyChange();
      }
      this.eraserBeforeSnapshot = null;
      this.eraserModified = false;
      this.requestRender();
      return;
    }

    if (this.activeTool.kind === "lasso") {
      if (this.isDraggingSelection) {
        this.isDraggingSelection = false;
        this.selectionDragStartWorld = null;
        const off = this.selectionDragOffset;
        this.selectionDragOffset = null;

        if (off && (Math.abs(off.x) > 0.01 || Math.abs(off.y) > 0.01)) {
          const before = this.doc.strokes
            .filter((s) => this.selectedIds.has(s.id))
            .map(cloneStroke);
          for (const s of this.doc.strokes) {
            if (!this.selectedIds.has(s.id)) continue;
            s.points = s.points.map((p) => [round2(p[0] + off.x), round2(p[1] + off.y), p[2]]);
            s.bbox = [
              round2(s.bbox[0] + off.x),
              round2(s.bbox[1] + off.y),
              round2(s.bbox[2] + off.x),
              round2(s.bbox[3] + off.y),
            ];
          }
          const after = this.doc.strokes
            .filter((s) => this.selectedIds.has(s.id))
            .map(cloneStroke);
          this.history.push(createModifyStrokesCommand(before, after));
          this.notifyChange();
        }
        this.requestRender();
        return;
      }

      if (this.lassoPoints.length >= 3) {
        for (const s of this.doc.strokes) {
          if (strokeSelectedByLasso(s, this.lassoPoints)) {
            this.selectedIds.add(s.id);
          }
        }
        this.callbacks.onSelectionChanged(this.selectedIds.size);
      }
      this.lassoPoints = [];
      this.requestRender();
      return;
    }

    if (this.activeStroke) {
      const smoothing = Math.min(1, Math.max(0, this.activeTool.smoothing));
      // Light simplification scaled by smoothing so low smoothing preserves fine detail
      const simplifyDist = (0.15 + smoothing * 0.75) / this.doc.viewport.zoom;
      const simplified = simplifyPoints(this.activeStroke.points, simplifyDist);
      this.activeStroke.points = simplified;
      this.activeStroke.bbox = computeBBox(simplified, this.activeStroke.width);
      const finished = this.activeStroke;
      this.activeStroke = null;
      this.doc.strokes.push(finished);
      this.history.push(createAddStrokesCommand([finished]));
      this.notifyChange();
      this.requestRender();
    }
  }

  private onPointerCancel(e: PointerEvent): void {
    this.touches.delete(e.pointerId);
    if (this.activePointerId === e.pointerId) {
      this.cancelActiveDrawing();
    }
    if (this.touches.size === 0) {
      this.isPanning = false;
      this.panLastScreen = null;
      this.pinchPrevCenter = null;
    }
  }

  private cancelActiveDrawing(): void {
    this.activeStroke = null;
    this.activePointerId = null;
    this.lassoPoints = [];
    this.eraserCursor = null;
    this.eraserBeforeSnapshot = null;
    this.eraserModified = false;
    this.isDraggingSelection = false;
    this.selectionDragOffset = null;
    this.requestRender();
  }

  private extractPressure(e: PointerEvent): number {
    if (e.pointerType === "pen") {
      return e.pressure > 0 ? e.pressure : 0.5;
    }
    return 0.55;
  }

  // ---- Multi-touch Pinch / Pan / Rotate ----

  private initPinchState(): void {
    const arr = Array.from(this.touches.values());
    if (arr.length < 2) return;
    const [a, b] = arr;
    this.pinchPrevCenter = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    this.pinchPrevDist = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
    this.pinchPrevAngle = Math.atan2(b.y - a.y, b.x - a.x);
  }

  private updatePinchGesture(): void {
    const arr = Array.from(this.touches.values());
    if (arr.length < 2) return;
    const [a, b] = arr;
    const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const dist = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
    const angle = Math.atan2(b.y - a.y, b.x - a.x);

    if (!this.pinchPrevCenter) {
      this.pinchPrevCenter = center;
      this.pinchPrevDist = dist;
      this.pinchPrevAngle = angle;
      return;
    }

    const anchorWorld = screenToWorld(
      this.pinchPrevCenter.x,
      this.pinchPrevCenter.y,
      this.doc.viewport,
      this.width,
      this.height
    );

    const scaleFactor = dist / this.pinchPrevDist;
    const newZoom = Math.min(20, Math.max(0.08, this.doc.viewport.zoom * scaleFactor));
    let dAngle = angle - this.pinchPrevAngle;
    if (dAngle > Math.PI) dAngle -= Math.PI * 2;
    if (dAngle < -Math.PI) dAngle += Math.PI * 2;

    this.doc.viewport.zoom = newZoom;
    this.doc.viewport.rotation += dAngle;

    if (this.settings.rotationSnap) {
      const deg = ((this.doc.viewport.rotation * 180) / Math.PI) % 360;
      const norm = deg > 180 ? deg - 360 : deg < -180 ? deg + 360 : deg;
      if (Math.abs(norm) < 1.8 && Math.abs(dAngle) < 0.015) {
        this.doc.viewport.rotation = 0;
      }
    }

    const afterWorld = screenToWorld(
      center.x,
      center.y,
      this.doc.viewport,
      this.width,
      this.height
    );
    this.doc.viewport.x += anchorWorld.x - afterWorld.x;
    this.doc.viewport.y += anchorWorld.y - afterWorld.y;

    this.pinchPrevCenter = center;
    this.pinchPrevDist = dist;
    this.pinchPrevAngle = angle;

    this.callbacks.onViewportChanged(this.doc.viewport);
    this.requestRender();
  }

  private panByScreenDelta(dx: number, dy: number): void {
    const vp = this.doc.viewport;
    const cos = Math.cos(-vp.rotation);
    const sin = Math.sin(-vp.rotation);
    const wdx = (dx / vp.zoom) * cos - (dy / vp.zoom) * sin;
    const wdy = (dx / vp.zoom) * sin + (dy / vp.zoom) * cos;
    vp.x -= wdx;
    vp.y -= wdy;
    this.callbacks.onViewportChanged(vp);
    this.requestRender();
  }

  // ---- Mouse Wheel (Windows Zoom / Shift+Wheel Rotate) ----

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const pos = this.getCanvasLocalPos(e);
    const before = screenToWorld(pos.x, pos.y, this.doc.viewport, this.width, this.height);

    if (e.shiftKey) {
      this.doc.viewport.rotation += e.deltaY * 0.0015;
    } else {
      const factor = Math.exp(-e.deltaY * 0.0015);
      this.doc.viewport.zoom = Math.min(20, Math.max(0.08, this.doc.viewport.zoom * factor));
    }

    const after = screenToWorld(pos.x, pos.y, this.doc.viewport, this.width, this.height);
    this.doc.viewport.x += before.x - after.x;
    this.doc.viewport.y += before.y - after.y;

    this.callbacks.onViewportChanged(this.doc.viewport);
    this.requestRender();
  }

  // ---- Keyboard Shortcuts (Windows) ----

  private onKeyDown(e: KeyboardEvent): void {
    if (!this.canvas.isConnected || this.canvas.offsetParent === null) return;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable)
    ) {
      return;
    }

    if (e.code === "Space") {
      this.spacePressed = true;
      this.canvas.style.cursor = "grab";
      return;
    }

    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      this.redo();
      return;
    }

    if (e.key === "Delete" || e.key === "Backspace") {
      if (this.selectedIds.size > 0) {
        e.preventDefault();
        this.deleteSelected();
      }
      return;
    }

    if (e.key === "Escape") {
      this.clearSelection();
      return;
    }

    if (e.key >= "1" && e.key <= "5") {
      this.callbacks.onToolIndexShortcut(parseInt(e.key, 10) - 1);
      return;
    }
    if (e.key.toLowerCase() === "p") {
      this.callbacks.onToolIndexShortcut(0);
    } else if (e.key.toLowerCase() === "e") {
      this.callbacks.onToolIndexShortcut(3);
    } else if (e.key.toLowerCase() === "l") {
      this.callbacks.onToolIndexShortcut(4);
    } else if (e.key === "0") {
      this.resetView();
    } else if (e.key.toLowerCase() === "f") {
      this.fitToContent();
    }
  }

  private onKeyUp(e: KeyboardEvent): void {
    if (e.code === "Space") {
      this.spacePressed = false;
      this.canvas.style.cursor = "";
    }
  }

  // ---- Slice Eraser & Selection Helpers ----

  private applyEraserAt(world: Point2D): void {
    const radius = this.activeTool.width / this.doc.viewport.zoom;
    this.eraserCursor = { x: world.x, y: world.y, radius };
    const nextStrokes: Stroke[] = [];
    let changed = false;

    for (const s of this.doc.strokes) {
      const sliced = sliceStrokeByCircle(s, world.x, world.y, radius);
      if (sliced === null) {
        nextStrokes.push(s);
      } else {
        changed = true;
        this.selectedIds.delete(s.id);
        for (const piece of sliced) {
          nextStrokes.push(piece);
        }
      }
    }

    if (changed) {
      this.doc.strokes = nextStrokes;
      this.eraserModified = true;
    }
  }

  private isPointInSelectionBBox(world: Point2D): boolean {
    const selected = this.doc.strokes.filter((s) => this.selectedIds.has(s.id));
    const bbox = combineBBoxes(selected);
    if (!bbox) return false;
    const pad = 12 / this.doc.viewport.zoom;
    return (
      world.x >= bbox[0] - pad &&
      world.x <= bbox[2] + pad &&
      world.y >= bbox[1] - pad &&
      world.y <= bbox[3] + pad
    );
  }

  // ---- Public Editing Actions ----

  undo(): void {
    const next = this.history.undo(this.doc.strokes);
    if (!next) return;
    this.doc.strokes = next;
    this.clearSelection();
    this.notifyChange();
    this.requestRender();
  }

  redo(): void {
    const next = this.history.redo(this.doc.strokes);
    if (!next) return;
    this.doc.strokes = next;
    this.clearSelection();
    this.notifyChange();
    this.requestRender();
  }

  clearSelection(): void {
    if (this.selectedIds.size === 0) return;
    this.selectedIds.clear();
    this.selectionDragOffset = null;
    this.callbacks.onSelectionChanged(0);
    this.requestRender();
  }

  updateSelectedColor(color: string): void {
    if (this.selectedIds.size === 0) return;
    const before = this.doc.strokes.filter((s) => this.selectedIds.has(s.id)).map(cloneStroke);
    for (const s of this.doc.strokes) {
      if (this.selectedIds.has(s.id)) {
        s.color = color;
      }
    }
    const after = this.doc.strokes.filter((s) => this.selectedIds.has(s.id)).map(cloneStroke);
    this.history.push(createModifyStrokesCommand(before, after));
    this.notifyChange();
    this.requestRender();
  }

  scaleSelectedWidth(factor: number): void {
    if (this.selectedIds.size === 0) return;
    const before = this.doc.strokes.filter((s) => this.selectedIds.has(s.id)).map(cloneStroke);
    for (const s of this.doc.strokes) {
      if (this.selectedIds.has(s.id)) {
        s.width = round2(Math.min(80, Math.max(0.5, s.width * factor)));
        s.bbox = computeBBox(s.points, s.width);
      }
    }
    const after = this.doc.strokes.filter((s) => this.selectedIds.has(s.id)).map(cloneStroke);
    this.history.push(createModifyStrokesCommand(before, after));
    this.notifyChange();
    this.requestRender();
  }

  duplicateSelected(): void {
    if (this.selectedIds.size === 0) return;
    const offset = 24 / this.doc.viewport.zoom;
    const copies: Stroke[] = [];
    for (const s of this.doc.strokes) {
      if (!this.selectedIds.has(s.id)) continue;
      const c = cloneStroke(s);
      c.id = generateId();
      c.points = c.points.map((p) => [round2(p[0] + offset), round2(p[1] + offset), p[2]]);
      c.bbox = computeBBox(c.points, c.width);
      copies.push(c);
    }
    this.doc.strokes.push(...copies);
    this.history.push(createAddStrokesCommand(copies));
    this.selectedIds = new Set(copies.map((c) => c.id));
    this.callbacks.onSelectionChanged(this.selectedIds.size);
    this.notifyChange();
    this.requestRender();
  }

  deleteSelected(): void {
    if (this.selectedIds.size === 0) return;
    const removed = this.doc.strokes.filter((s) => this.selectedIds.has(s.id));
    this.doc.strokes = this.doc.strokes.filter((s) => !this.selectedIds.has(s.id));
    this.history.push(createRemoveStrokesCommand(removed));
    this.clearSelection();
    this.notifyChange();
    this.requestRender();
  }

  resetView(): void {
    this.doc.viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };
    this.callbacks.onViewportChanged(this.doc.viewport);
    this.requestRender();
  }

  resetRotation(): void {
    this.doc.viewport.rotation = 0;
    this.callbacks.onViewportChanged(this.doc.viewport);
    this.requestRender();
  }

  fitToContent(): void {
    const bbox = combineBBoxes(this.doc.strokes);
    if (!bbox) {
      this.resetView();
      return;
    }
    const contentW = Math.max(40, bbox[2] - bbox[0]);
    const contentH = Math.max(40, bbox[3] - bbox[1]);
    const pad = 80;
    const scaleX = (this.width - pad) / contentW;
    const scaleY = (this.height - pad) / contentH;
    const zoom = Math.min(4, Math.max(0.1, Math.min(scaleX, scaleY)));
    this.doc.viewport = {
      x: (bbox[0] + bbox[2]) / 2,
      y: (bbox[1] + bbox[3]) / 2,
      zoom,
      rotation: 0,
    };
    this.callbacks.onViewportChanged(this.doc.viewport);
    this.requestRender();
  }

  private notifyChange(): void {
    this.callbacks.onHistoryChanged(this.history.canUndo(), this.history.canRedo());
    this.callbacks.onDocumentChanged();
  }
}
