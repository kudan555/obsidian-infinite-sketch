import {
  buildShapePoints,
  combineAllBBoxes,
  computeBBox,
  computeImageBBox,
  computeTextBBox,
  deformStrokeEndpoint,
  findNearestStroke,
  Point2D,
  pointInBBox,
  pointInPolygon,
  round2,
  screenToWorld,
  simplifyPoints,
  sliceStrokeByCircle,
  strokeSelectedByLasso,
  transformStrokePoints,
  worldToScreen,
} from "./geometry";
import {
  cloneImage,
  cloneState,
  cloneStroke,
  cloneText,
  createAddStrokesCommand,
  createModifyStrokesCommand,
  createStateSnapshotCommand,
  DocState,
  HistoryManager,
} from "./history";
import { renderCanvas, SelectionTransform } from "./renderer";
import {
  BackgroundStyle,
  BrushType,
  generateId,
  getStrokeLayer,
  ImageItem,
  InfiniteSketchSettings,
  ShapeType,
  Stroke,
  StrokePoint,
  TextItem,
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

type SelectionDragMode =
  | "none"
  | "move"
  | "scale"
  | "rotate"
  | "endpoint-start"
  | "endpoint-end";

export interface ControllerCallbacks {
  onDocumentChanged: () => void;
  onSelectionChanged: (selectedCount: number, selectedText: TextItem | null) => void;
  onViewportChanged: (viewport: Viewport) => void;
  onHistoryChanged: (canUndo: boolean, canRedo: boolean) => void;
  onToolIndexShortcut: (index: number) => void;
  onSelectModeShortcut: () => void;
  onRequestTextInput: (x: number, y: number, width?: number) => void;
  onRequestEditText?: (item: TextItem) => void;
  onCanvasTapWhileEditingText?: () => boolean;
  resolveImageUrl: (path: string) => string;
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
  private lassoStartScreen: Point2D | null = null;
  private lastTextTapId: string | null = null;
  private lastTextTapTime = 0;

  // PowerPoint-style Text Box & Shape drag state
  private textBoxDraft: { x0: number; y0: number; x1: number; y1: number } | null = null;
  private editingTextId: string | null = null;
  private shapeDragStart: Point2D | null = null;
  private imageCache = new Map<string, HTMLImageElement>();

  // Continuous sweep eraser / nudge state
  private eraserCursor: { x: number; y: number; radius: number; color?: string } | null = null;
  private eraserLastWorld: Point2D | null = null;
  private eraserBeforeState: DocState | null = null;
  private eraserModified = false;
  private nudgeLastWorld: Point2D | null = null;
  private nudgeBeforeState: DocState | null = null;
  private nudgeModified = false;

  // Selection transform / endpoint pull state
  private selectionMode: SelectionDragMode = "none";
  private selectionDragStartWorld: Point2D | null = null;
  private selectionPivot: Point2D = { x: 0, y: 0 };
  private selectionStartDist = 1;
  private selectionStartAngle = 0;
  private selectionTransform: SelectionTransform | null = null;
  private endpointOrigStroke: Stroke | null = null;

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
    if (!Array.isArray(doc.texts)) doc.texts = [];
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

  private getTexts(): TextItem[] {
    if (!this.doc.texts) this.doc.texts = [];
    return this.doc.texts;
  }

  private getImages(): ImageItem[] {
    if (!this.doc.images) this.doc.images = [];
    return this.doc.images;
  }

  private getImageElement(path: string): HTMLImageElement | null {
    let img = this.imageCache.get(path);
    if (!img) {
      img = new Image();
      img.onload = () => this.requestRender();
      img.src = this.callbacks.resolveImageUrl(path);
      this.imageCache.set(path, img);
    }
    return img;
  }

  private snapshotState(): DocState {
    return cloneState({
      strokes: this.doc.strokes,
      texts: this.getTexts(),
      images: this.getImages(),
    });
  }

  private emitSelection(): void {
    const texts = this.getTexts();
    let singleText: TextItem | null = null;
    if (this.selectedIds.size === 1) {
      const onlyId = Array.from(this.selectedIds)[0];
      singleText = texts.find((t) => t.id === onlyId) ?? null;
    }
    this.callbacks.onSelectionChanged(this.selectedIds.size, singleText);
  }

  setDocument(doc: VecSketchDocument): void {
    if (!Array.isArray(doc.texts)) doc.texts = [];
    this.doc = doc;
    this.history.clear();
    this.selectedIds.clear();
    this.selectionTransform = null;
    this.selectionMode = "none";
    this.activeStroke = null;
    this.lassoPoints = [];
    this.emitSelection();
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
          selectionTransform: this.selectionTransform,
          lassoPoints: this.lassoPoints,
          eraserCursor: this.eraserCursor,
          textBoxDraft: this.textBoxDraft,
          editingTextId: this.editingTextId,
          getImageElement: (p) => this.getImageElement(p),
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

  // ---- Text Box & Image Creation ----

  worldToScreenPos(wx: number, wy: number): Point2D {
    return worldToScreen(wx, wy, this.doc.viewport, this.width, this.height);
  }

  getZoom(): number {
    return this.doc.viewport.zoom;
  }

  isDarkBackground(): boolean {
    return this.doc.background.startsWith("dark");
  }

  setEditingTextId(id: string | null): void {
    this.editingTextId = id;
    this.requestRender();
  }

  addTextAt(rawText: string, x: number, y: number, width?: number, color?: string): TextItem | null {
    const trimmed = rawText.trim();
    if (!trimmed) return null;
    const before = this.snapshotState();
    const vp = this.doc.viewport;
    const fontSize = round2(Math.max(12, Math.min(72, 20 / vp.zoom)));
    const defaultColor = this.doc.background.startsWith("dark") ? "#f3f4f6" : "#1c1b1a";

    const item: TextItem = {
      id: generateId(),
      x: round2(x),
      y: round2(y),
      text: trimmed,
      color: color ?? defaultColor,
      fontSize,
      width: width && width > fontSize * 2 ? round2(width) : undefined,
      rotation: 0,
      layer: 2,
      bbox: [0, 0, 0, 0],
    };
    item.bbox = computeTextBBox(item);

    this.getTexts().push(item);
    this.history.push(createStateSnapshotCommand(before, this.snapshotState()));
    this.selectedIds = new Set([item.id]);
    this.emitSelection();
    this.notifyChange();
    this.requestRender();
    return item;
  }

  addImageAtCenter(path: string, naturalWidth: number, naturalHeight: number): ImageItem {
    const before = this.snapshotState();
    const vp = this.doc.viewport;
    const maxWorldW = Math.max(160, (this.width * 0.55) / vp.zoom);
    const maxWorldH = Math.max(160, (this.height * 0.55) / vp.zoom);
    const ratio = Math.min(
      1,
      maxWorldW / Math.max(1, naturalWidth),
      maxWorldH / Math.max(1, naturalHeight)
    );
    const w = round2(Math.max(40, naturalWidth * ratio));
    const h = round2(Math.max(40, naturalHeight * ratio));

    const item: ImageItem = {
      id: generateId(),
      path,
      x: round2(vp.x - w * 0.5),
      y: round2(vp.y - h * 0.5),
      width: w,
      height: h,
      rotation: 0,
      layer: 0,
      bbox: [0, 0, 0, 0],
    };
    item.bbox = computeImageBBox(item);

    this.getImages().push(item);
    this.history.push(createStateSnapshotCommand(before, this.snapshotState()));
    this.selectedIds = new Set([item.id]);
    this.emitSelection();
    this.notifyChange();
    this.requestRender();
    return item;
  }

  updateTextContent(id: string, newText: string): void {
    const trimmed = newText.trim();
    const texts = this.getTexts();
    const target = texts.find((t) => t.id === id);
    if (!target) return;

    const before = this.snapshotState();
    if (!trimmed) {
      this.doc.texts = texts.filter((t) => t.id !== id);
      this.selectedIds.delete(id);
    } else {
      target.text = trimmed;
      target.bbox = computeTextBBox(target);
    }
    this.history.push(createStateSnapshotCommand(before, this.snapshotState()));
    this.emitSelection();
    this.notifyChange();
    this.requestRender();
  }

  // ---- Pointer / Touch / Stylus Handling ----

  private onPointerDown(e: PointerEvent): void {
    // If user is currently typing in the inline text editor, tapping canvas commits it cleanly!
    if (this.callbacks.onCanvasTapWhileEditingText?.()) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    e.preventDefault();
    e.stopPropagation();
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable
    }

    const pos = this.getCanvasLocalPos(e);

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

      if (
        this.palmRejection &&
        this.activeTool.kind !== "lasso" &&
        this.activeTool.kind !== "nudge" &&
        this.activeTool.kind !== "text" &&
        this.activeTool.kind !== "rect" &&
        this.activeTool.kind !== "ellipse" &&
        this.activeTool.kind !== "line"
      ) {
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

    if (this.activeTool.kind === "nudge") {
      this.nudgeBeforeState = this.snapshotState();
      this.nudgeLastWorld = world;
      this.nudgeModified = false;
      this.eraserCursor = {
        x: world.x,
        y: world.y,
        radius: 30 / this.doc.viewport.zoom,
        color: "nudge",
      };
      this.requestRender();
      return;
    }

    if (this.activeTool.kind === "eraser") {
      this.eraserBeforeState = this.snapshotState();
      this.eraserModified = false;
      this.eraserLastWorld = world;
      this.applyEraserSweep(world, world);
      this.requestRender();
      return;
    }

    if (this.activeTool.kind === "lasso") {
      if (this.selectedIds.size > 0) {
        const hitMode = this.hitTestSelectionHandles(world);
        if (hitMode !== "none") {
          this.beginSelectionGesture(hitMode, world);
          return;
        }
      }
      this.clearSelection();
      this.lassoStartScreen = pos;
      this.lassoPoints = [world];
      this.requestRender();
      return;
    }

    if (this.activeTool.kind === "text") {
      this.textBoxDraft = { x0: world.x, y0: world.y, x1: world.x, y1: world.y };
      this.requestRender();
      return;
    }

    if (
      this.activeTool.kind === "rect" ||
      this.activeTool.kind === "ellipse" ||
      this.activeTool.kind === "line"
    ) {
      this.shapeDragStart = world;
      const pts = buildShapePoints(this.activeTool.kind, world.x, world.y, world.x, world.y);
      this.activeStroke = {
        id: generateId(),
        tool: "pen",
        color: this.activeTool.color,
        width: this.activeTool.width,
        opacity: this.activeTool.opacity,
        pressureSensitivity: 0,
        layer: 1,
        sharpCorners: this.activeTool.kind === "rect" || this.activeTool.kind === "line",
        points: pts,
        bbox: computeBBox(pts, this.activeTool.width),
      };
      this.requestRender();
      return;
    }

    // Brush drawing (pen / marker / fill)
    const pressure = this.extractPressure(e);
    this.smoothX = world.x;
    this.smoothY = world.y;
    this.smoothP = pressure;

    const pt: StrokePoint = [round2(world.x), round2(world.y), round2(pressure)];
    const kind = this.activeTool.kind as BrushType;
    this.activeStroke = {
      id: generateId(),
      tool: kind,
      color: this.activeTool.color,
      width: this.activeTool.width,
      opacity: this.activeTool.opacity,
      pressureSensitivity: this.activeTool.pressureSensitivity,
      layer: kind === "fill" ? 0 : 1,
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

    if (
      this.activePointerId === null &&
      (this.activeTool.kind === "eraser" || this.activeTool.kind === "nudge")
    ) {
      const world = screenToWorld(pos.x, pos.y, this.doc.viewport, this.width, this.height);
      const isNudge = this.activeTool.kind === "nudge";
      this.eraserCursor = {
        x: world.x,
        y: world.y,
        radius: (isNudge ? 30 : this.activeTool.width) / this.doc.viewport.zoom,
        color: isNudge ? "nudge" : undefined,
      };
      this.requestRender();
      return;
    }

    if (this.activePointerId !== e.pointerId) return;

    const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [e];
    const batch = events.length > 0 ? events : [e];

    if (this.activeTool.kind === "nudge") {
      const world = screenToWorld(pos.x, pos.y, this.doc.viewport, this.width, this.height);
      const r = 30 / this.doc.viewport.zoom;
      if (this.nudgeLastWorld) {
        const dx = world.x - this.nudgeLastWorld.x;
        const dy = world.y - this.nudgeLastWorld.y;
        if (Math.abs(dx) > 1e-4 || Math.abs(dy) > 1e-4) {
          this.applyNudgeAt(this.nudgeLastWorld.x, this.nudgeLastWorld.y, dx, dy, r);
        }
      }
      this.nudgeLastWorld = world;
      this.eraserCursor = { x: world.x, y: world.y, radius: r, color: "nudge" };
      this.requestRender();
      return;
    }

    if (this.activeTool.kind === "eraser") {
      for (const ev of batch) {
        const p = this.getCanvasLocalPos(ev);
        const w = screenToWorld(p.x, p.y, this.doc.viewport, this.width, this.height);
        const from = this.eraserLastWorld ?? w;
        this.applyEraserSweep(from, w);
        this.eraserLastWorld = w;
      }
      this.requestRender();
      return;
    }

    if (this.activeTool.kind === "lasso") {
      const world = screenToWorld(pos.x, pos.y, this.doc.viewport, this.width, this.height);
      if (this.selectionMode !== "none") {
        this.updateSelectionGesture(world);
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

    if (this.activeTool.kind === "text" && this.textBoxDraft) {
      const world = screenToWorld(pos.x, pos.y, this.doc.viewport, this.width, this.height);
      this.textBoxDraft.x1 = world.x;
      this.textBoxDraft.y1 = world.y;
      this.requestRender();
      return;
    }

    if (
      (this.activeTool.kind === "rect" ||
        this.activeTool.kind === "ellipse" ||
        this.activeTool.kind === "line") &&
      this.shapeDragStart &&
      this.activeStroke
    ) {
      let world = screenToWorld(pos.x, pos.y, this.doc.viewport, this.width, this.height);
      if (e.shiftKey) {
        const dx = world.x - this.shapeDragStart.x;
        const dy = world.y - this.shapeDragStart.y;
        if (this.activeTool.kind === "line") {
          const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
          const dist = Math.hypot(dx, dy);
          world = {
            x: this.shapeDragStart.x + Math.cos(angle) * dist,
            y: this.shapeDragStart.y + Math.sin(angle) * dist,
          };
        } else {
          const side = Math.max(Math.abs(dx), Math.abs(dy));
          world = {
            x: this.shapeDragStart.x + Math.sign(dx || 1) * side,
            y: this.shapeDragStart.y + Math.sign(dy || 1) * side,
          };
        }
      }
      const pts = buildShapePoints(
        this.activeTool.kind as ShapeType,
        this.shapeDragStart.x,
        this.shapeDragStart.y,
        world.x,
        world.y
      );
      this.activeStroke.points = pts;
      this.activeStroke.bbox = computeBBox(pts, this.activeStroke.width);
      this.requestRender();
      return;
    }

    if (this.activeStroke) {
      const smoothing = Math.min(1, Math.max(0, this.activeTool.smoothing));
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
        if (this.palmRejection && this.activeTool.kind !== "lasso") {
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

    if (this.activeTool.kind === "nudge") {
      this.eraserCursor = null;
      this.nudgeLastWorld = null;
      if (this.nudgeModified && this.nudgeBeforeState) {
        this.history.push(
          createStateSnapshotCommand(this.nudgeBeforeState, this.snapshotState())
        );
        this.notifyChange();
      }
      this.nudgeBeforeState = null;
      this.nudgeModified = false;
      this.requestRender();
      return;
    }

    if (this.activeTool.kind === "eraser") {
      this.eraserCursor = null;
      this.eraserLastWorld = null;
      if (this.eraserModified && this.eraserBeforeState) {
        this.history.push(
          createStateSnapshotCommand(this.eraserBeforeState, this.snapshotState())
        );
        this.notifyChange();
      }
      this.eraserBeforeState = null;
      this.eraserModified = false;
      this.requestRender();
      return;
    }

    if (this.activeTool.kind === "lasso") {
      if (this.selectionMode !== "none") {
        const wasMove = this.selectionMode === "move";
        const movedDist = this.selectionTransform
          ? Math.hypot(this.selectionTransform.dx, this.selectionTransform.dy)
          : 999;
        this.commitSelectionGesture();
        // Double-tap on already-selected single text => open direct inline edit!
        if (wasMove && movedDist < 6 / this.doc.viewport.zoom && this.selectedIds.size === 1) {
          const onlyId = Array.from(this.selectedIds)[0];
          const textItem = this.getTexts().find((t) => t.id === onlyId);
          if (textItem) {
            const now = performance.now();
            if (this.lastTextTapId === textItem.id && now - this.lastTextTapTime < 420) {
              this.lastTextTapId = null;
              this.lastTextTapTime = 0;
              this.callbacks.onRequestEditText?.(textItem);
            } else {
              this.lastTextTapId = textItem.id;
              this.lastTextTapTime = now;
            }
          }
        }
        this.requestRender();
        return;
      }

      const pos = this.getCanvasLocalPos(e);
      const isTap =
        this.lassoStartScreen &&
        Math.hypot(pos.x - this.lassoStartScreen.x, pos.y - this.lassoStartScreen.y) < 10;

      if (isTap) {
        const world = screenToWorld(pos.x, pos.y, this.doc.viewport, this.width, this.height);
        // Prioritize text boxes on 1-tap
        const texts = this.getTexts();
        let hitText: TextItem | null = null;
        for (let i = texts.length - 1; i >= 0; i--) {
          if (pointInBBox(world.x, world.y, texts[i].bbox, 8 / this.doc.viewport.zoom)) {
            hitText = texts[i];
            break;
          }
        }
        if (hitText) {
          this.selectedIds.add(hitText.id);
          this.emitSelection();
          this.lastTextTapId = hitText.id;
          this.lastTextTapTime = performance.now();
        } else {
          const hit = findNearestStroke(
            this.doc.strokes,
            world.x,
            world.y,
            16 / this.doc.viewport.zoom
          );
          if (hit) {
            this.selectedIds.add(hit.id);
            this.emitSelection();
          } else {
            const imgs = this.getImages();
            for (let i = imgs.length - 1; i >= 0; i--) {
              if (pointInBBox(world.x, world.y, imgs[i].bbox, 6 / this.doc.viewport.zoom)) {
                this.selectedIds.add(imgs[i].id);
                this.emitSelection();
                break;
              }
            }
          }
        }
      } else if (this.lassoPoints.length >= 3) {
        for (const s of this.doc.strokes) {
          if (strokeSelectedByLasso(s, this.lassoPoints)) {
            this.selectedIds.add(s.id);
          }
        }
        for (const t of this.getTexts()) {
          const cx = (t.bbox[0] + t.bbox[2]) * 0.5;
          const cy = (t.bbox[1] + t.bbox[3]) * 0.5;
          if (pointInPolygon(cx, cy, this.lassoPoints)) {
            this.selectedIds.add(t.id);
          }
        }
        for (const im of this.getImages()) {
          const cx = (im.bbox[0] + im.bbox[2]) * 0.5;
          const cy = (im.bbox[1] + im.bbox[3]) * 0.5;
          if (pointInPolygon(cx, cy, this.lassoPoints)) {
            this.selectedIds.add(im.id);
          }
        }
        this.emitSelection();
      }
      this.lassoPoints = [];
      this.lassoStartScreen = null;
      this.requestRender();
      return;
    }

    if (this.activeTool.kind === "text" && this.textBoxDraft) {
      const d = this.textBoxDraft;
      this.textBoxDraft = null;
      const rx = Math.min(d.x0, d.x1);
      const ry = Math.min(d.y0, d.y1);
      const rw = Math.abs(d.x1 - d.x0);
      this.requestRender();
      this.callbacks.onRequestTextInput(
        rx,
        ry,
        rw > 30 / this.doc.viewport.zoom ? rw : undefined
      );
      return;
    }

    if (
      (this.activeTool.kind === "rect" ||
        this.activeTool.kind === "ellipse" ||
        this.activeTool.kind === "line") &&
      this.activeStroke
    ) {
      const finished = this.activeStroke;
      this.activeStroke = null;
      this.shapeDragStart = null;
      const [minX, minY, maxX, maxY] = finished.bbox;
      if (Math.hypot(maxX - minX, maxY - minY) > 4 / this.doc.viewport.zoom) {
        this.doc.strokes.push(finished);
        this.history.push(createAddStrokesCommand([finished]));
        this.notifyChange();
      }
      this.requestRender();
      return;
    }

    if (this.activeStroke) {
      const smoothing = Math.min(1, Math.max(0, this.activeTool.smoothing));
      const simplifyDist = (0.15 + smoothing * 0.75) / this.doc.viewport.zoom;
      const simplified = simplifyPoints(this.activeStroke.points, simplifyDist);
      const finished = this.activeStroke;
      this.activeStroke = null;

      if (finished.tool === "fill" && simplified.length < 3) {
        this.requestRender();
        return;
      }

      finished.points = simplified;
      finished.bbox = computeBBox(simplified, finished.tool === "fill" ? 2 : finished.width);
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
    this.lassoStartScreen = null;
    this.eraserCursor = null;
    this.eraserLastWorld = null;
    this.eraserBeforeState = null;
    this.eraserModified = false;
    this.selectionMode = "none";
    this.selectionTransform = null;
    this.endpointOrigStroke = null;
    this.requestRender();
  }

  private extractPressure(e: PointerEvent): number {
    if (e.pointerType === "pen") {
      return e.pressure > 0 ? e.pressure : 0.5;
    }
    return 0.55;
  }

  // ---- Selection Handle Hit Testing & Transform Gestures ----

  private getSelectedBBox() {
    const bboxes = [
      ...this.doc.strokes.filter((s) => this.selectedIds.has(s.id)).map((s) => s.bbox),
      ...this.getTexts().filter((t) => this.selectedIds.has(t.id)).map((t) => t.bbox),
      ...this.getImages().filter((im) => this.selectedIds.has(im.id)).map((im) => im.bbox),
    ];
    return combineAllBBoxes(bboxes);
  }

  private hitTestSelectionHandles(world: Point2D): SelectionDragMode {
    const selectedStrokes = this.doc.strokes.filter((s) => this.selectedIds.has(s.id));
    const selectedTexts = this.getTexts().filter((t) => this.selectedIds.has(t.id));
    const selectedImages = this.getImages().filter((im) => this.selectedIds.has(im.id));
    if (
      selectedStrokes.length === 0 &&
      selectedTexts.length === 0 &&
      selectedImages.length === 0
    ) {
      return "none";
    }

    const hitR = 20 / this.doc.viewport.zoom;

    // 1. Single-stroke endpoint handles
    if (
      selectedStrokes.length === 1 &&
      selectedTexts.length === 0 &&
      selectedImages.length === 0 &&
      selectedStrokes[0].tool !== "fill" &&
      selectedStrokes[0].points.length >= 2
    ) {
      const pts = selectedStrokes[0].points;
      const sp = pts[0];
      const ep = pts[pts.length - 1];
      if (Math.hypot(world.x - ep[0], world.y - ep[1]) <= hitR) {
        return "endpoint-end";
      }
      if (Math.hypot(world.x - sp[0], world.y - sp[1]) <= hitR) {
        return "endpoint-start";
      }
    }

    const bbox = this.getSelectedBBox();
    if (!bbox) return "none";

    const pad = 10 / this.doc.viewport.zoom;
    const rx = bbox[0] - pad;
    const ry = bbox[1] - pad;
    const rw = bbox[2] - bbox[0] + pad * 2;
    const rh = bbox[3] - bbox[1] + pad * 2;

    // 2. Top-center rotation handle
    const rotX = rx + rw / 2;
    const rotY = ry - 24 / this.doc.viewport.zoom;
    if (Math.hypot(world.x - rotX, world.y - rotY) <= hitR) {
      return "rotate";
    }

    // 3. 4 corner resize handles
    const corners: [number, number][] = [
      [rx, ry],
      [rx + rw, ry],
      [rx + rw, ry + rh],
      [rx, ry + rh],
    ];
    for (const [cx, cy] of corners) {
      if (Math.hypot(world.x - cx, world.y - cy) <= hitR) {
        return "scale";
      }
    }

    // 4. Inside bounding box => move
    if (world.x >= rx && world.x <= rx + rw && world.y >= ry && world.y <= ry + rh) {
      return "move";
    }

    return "none";
  }

  private beginSelectionGesture(mode: SelectionDragMode, world: Point2D): void {
    this.selectionMode = mode;
    this.selectionDragStartWorld = world;

    const selectedStrokes = this.doc.strokes.filter((s) => this.selectedIds.has(s.id));
    if (mode === "endpoint-start" || mode === "endpoint-end") {
      this.endpointOrigStroke = selectedStrokes[0] ? cloneStroke(selectedStrokes[0]) : null;
      this.selectionTransform = null;
      return;
    }

    const bbox = this.getSelectedBBox();
    const pivotX = bbox ? (bbox[0] + bbox[2]) * 0.5 : world.x;
    const pivotY = bbox ? (bbox[1] + bbox[3]) * 0.5 : world.y;
    this.selectionPivot = { x: pivotX, y: pivotY };
    this.selectionStartDist = Math.max(
      8 / this.doc.viewport.zoom,
      Math.hypot(world.x - pivotX, world.y - pivotY)
    );
    this.selectionStartAngle = Math.atan2(world.y - pivotY, world.x - pivotX);
    this.selectionTransform = {
      dx: 0,
      dy: 0,
      pivotX,
      pivotY,
      scale: 1,
      rotation: 0,
    };
  }

  private updateSelectionGesture(world: Point2D): void {
    if (!this.selectionDragStartWorld) return;

    if (
      (this.selectionMode === "endpoint-start" || this.selectionMode === "endpoint-end") &&
      this.endpointOrigStroke
    ) {
      const dx = world.x - this.selectionDragStartWorld.x;
      const dy = world.y - this.selectionDragStartWorld.y;
      const which = this.selectionMode === "endpoint-start" ? "start" : "end";
      const target = this.doc.strokes.find((s) => s.id === this.endpointOrigStroke!.id);
      if (target) {
        target.points = deformStrokeEndpoint(this.endpointOrigStroke.points, which, dx, dy);
        target.bbox = computeBBox(target.points, target.width);
      }
      return;
    }

    if (!this.selectionTransform) return;

    if (this.selectionMode === "move") {
      this.selectionTransform.dx = world.x - this.selectionDragStartWorld.x;
      this.selectionTransform.dy = world.y - this.selectionDragStartWorld.y;
    } else if (this.selectionMode === "scale") {
      const dist = Math.hypot(
        world.x - this.selectionPivot.x,
        world.y - this.selectionPivot.y
      );
      this.selectionTransform.scale = Math.min(8, Math.max(0.15, dist / this.selectionStartDist));
    } else if (this.selectionMode === "rotate") {
      const angle = Math.atan2(
        world.y - this.selectionPivot.y,
        world.x - this.selectionPivot.x
      );
      this.selectionTransform.rotation = angle - this.selectionStartAngle;
    }
  }

  private commitSelectionGesture(): void {
    const mode = this.selectionMode;
    this.selectionMode = "none";
    this.selectionDragStartWorld = null;

    if ((mode === "endpoint-start" || mode === "endpoint-end") && this.endpointOrigStroke) {
      const target = this.doc.strokes.find((s) => s.id === this.endpointOrigStroke!.id);
      if (target) {
        this.history.push(
          createModifyStrokesCommand([this.endpointOrigStroke], [cloneStroke(target)])
        );
        this.notifyChange();
      }
      this.endpointOrigStroke = null;
      return;
    }

    const xf = this.selectionTransform;
    this.selectionTransform = null;
    if (!xf) return;

    const changed =
      Math.abs(xf.dx) > 0.01 ||
      Math.abs(xf.dy) > 0.01 ||
      Math.abs(xf.scale - 1) > 0.005 ||
      Math.abs(xf.rotation) > 0.005;

    if (!changed) return;

    const before = this.snapshotState();

    for (const s of this.doc.strokes) {
      if (!this.selectedIds.has(s.id)) continue;
      if (xf.scale !== 1 || xf.rotation !== 0) {
        s.points = transformStrokePoints(
          s.points,
          xf.pivotX,
          xf.pivotY,
          xf.scale,
          xf.rotation
        );
        if (xf.scale !== 1) {
          s.width = round2(Math.min(120, Math.max(0.4, s.width * xf.scale)));
        }
      }
      if (xf.dx !== 0 || xf.dy !== 0) {
        s.points = s.points.map((p) => [round2(p[0] + xf.dx), round2(p[1] + xf.dy), p[2]]);
      }
      s.bbox = computeBBox(s.points, s.tool === "fill" ? 2 : s.width);
    }

    const cos = Math.cos(xf.rotation);
    const sin = Math.sin(xf.rotation);
    for (const t of this.getTexts()) {
      if (!this.selectedIds.has(t.id)) continue;
      if (xf.scale !== 1 || xf.rotation !== 0) {
        const rx = (t.x - xf.pivotX) * xf.scale;
        const ry = (t.y - xf.pivotY) * xf.scale;
        t.x = round2(xf.pivotX + rx * cos - ry * sin);
        t.y = round2(xf.pivotY + rx * sin + ry * cos);
        t.fontSize = round2(Math.min(200, Math.max(8, t.fontSize * xf.scale)));
        if (t.width) t.width = round2(t.width * xf.scale);
        t.rotation = round2((t.rotation ?? 0) + xf.rotation);
      }
      if (xf.dx !== 0 || xf.dy !== 0) {
        t.x = round2(t.x + xf.dx);
        t.y = round2(t.y + xf.dy);
      }
      t.bbox = computeTextBBox(t);
    }

    for (const im of this.getImages()) {
      if (!this.selectedIds.has(im.id)) continue;
      if (xf.scale !== 1 || xf.rotation !== 0) {
        const cx = im.x + im.width * 0.5;
        const cy = im.y + im.height * 0.5;
        const rx = (cx - xf.pivotX) * xf.scale;
        const ry = (cy - xf.pivotY) * xf.scale;
        const ncx = xf.pivotX + rx * cos - ry * sin;
        const ncy = xf.pivotY + rx * sin + ry * cos;
        im.width = round2(Math.max(16, im.width * xf.scale));
        im.height = round2(Math.max(16, im.height * xf.scale));
        im.x = round2(ncx - im.width * 0.5);
        im.y = round2(ncy - im.height * 0.5);
        im.rotation = round2((im.rotation ?? 0) + xf.rotation);
      }
      if (xf.dx !== 0 || xf.dy !== 0) {
        im.x = round2(im.x + xf.dx);
        im.y = round2(im.y + xf.dy);
      }
      im.bbox = computeImageBBox(im);
    }

    this.history.push(createStateSnapshotCommand(before, this.snapshotState()));
    this.notifyChange();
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

    if (e.key >= "1" && e.key <= "8") {
      this.callbacks.onToolIndexShortcut(parseInt(e.key, 10) - 1);
      return;
    }
    if (e.key.toLowerCase() === "l" || e.key.toLowerCase() === "v") {
      this.callbacks.onSelectModeShortcut();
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

  // ---- Concepts-style Nudge Tool ----

  private applyNudgeAt(cx: number, cy: number, dx: number, dy: number, radius: number): void {
    const rSq = radius * radius;
    for (const s of this.doc.strokes) {
      if (
        cx + radius < s.bbox[0] ||
        cx - radius > s.bbox[2] ||
        cy + radius < s.bbox[1] ||
        cy - radius > s.bbox[3]
      ) {
        continue;
      }
      let touched = false;
      for (let i = 0; i < s.points.length; i++) {
        const pt = s.points[i];
        const distSq = (pt[0] - cx) * (pt[0] - cx) + (pt[1] - cy) * (pt[1] - cy);
        if (distSq < rSq) {
          const dist = Math.sqrt(distSq);
          // Smooth cosine falloff from 1 at cursor center to 0 at cursor edge
          const w = 0.5 * (1 + Math.cos((Math.PI * dist) / radius));
          pt[0] = round2(pt[0] + dx * w);
          pt[1] = round2(pt[1] + dy * w);
          touched = true;
        }
      }
      if (touched) {
        s.bbox = computeBBox(s.points, s.tool === "fill" ? 2 : s.width);
        this.nudgeModified = true;
      }
    }
  }

  // ---- Continuous Sweep Slice Eraser ----

  private applyEraserSweep(from: Point2D, to: Point2D): void {
    const radius = this.activeTool.width / this.doc.viewport.zoom;
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    const stepSize = Math.max(0.5, radius * 0.35);
    const steps = Math.max(1, Math.ceil(dist / stepSize));

    for (let sIdx = 1; sIdx <= steps; sIdx++) {
      const t = sIdx / steps;
      const wx = from.x + (to.x - from.x) * t;
      const wy = from.y + (to.y - from.y) * t;
      this.applyEraserCircle(wx, wy, radius);
    }
    this.eraserCursor = { x: to.x, y: to.y, radius };
  }

  private applyEraserCircle(wx: number, wy: number, radius: number): void {
    const nextStrokes: Stroke[] = [];
    let changed = false;

    for (const s of this.doc.strokes) {
      const sliced = sliceStrokeByCircle(s, wx, wy, radius);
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

  // ---- Public Editing Actions ----

  undo(): void {
    const next = this.history.undo({
      strokes: this.doc.strokes,
      texts: this.getTexts(),
      images: this.getImages(),
    });
    if (!next) return;
    this.doc.strokes = next.strokes;
    this.doc.texts = next.texts;
    this.doc.images = next.images;
    this.clearSelection();
    this.notifyChange();
    this.requestRender();
  }

  redo(): void {
    const next = this.history.redo({
      strokes: this.doc.strokes,
      texts: this.getTexts(),
      images: this.getImages(),
    });
    if (!next) return;
    this.doc.strokes = next.strokes;
    this.doc.texts = next.texts;
    this.doc.images = next.images;
    this.clearSelection();
    this.notifyChange();
    this.requestRender();
  }

  clearSelection(): void {
    if (this.selectedIds.size === 0) return;
    this.selectedIds.clear();
    this.selectionTransform = null;
    this.selectionMode = "none";
    this.emitSelection();
    this.requestRender();
  }

  updateSelectedColor(color: string): void {
    if (this.selectedIds.size === 0) return;
    const before = this.snapshotState();
    for (const s of this.doc.strokes) {
      if (this.selectedIds.has(s.id)) s.color = color;
    }
    for (const t of this.getTexts()) {
      if (this.selectedIds.has(t.id)) t.color = color;
    }
    this.history.push(createStateSnapshotCommand(before, this.snapshotState()));
    this.notifyChange();
    this.requestRender();
  }

  scaleSelectedWidth(factor: number): void {
    if (this.selectedIds.size === 0) return;
    const before = this.snapshotState();
    for (const s of this.doc.strokes) {
      if (this.selectedIds.has(s.id)) {
        s.width = round2(Math.min(80, Math.max(0.5, s.width * factor)));
        s.bbox = computeBBox(s.points, s.width);
      }
    }
    for (const t of this.getTexts()) {
      if (this.selectedIds.has(t.id)) {
        t.fontSize = round2(Math.min(180, Math.max(8, t.fontSize * factor)));
        t.bbox = computeTextBBox(t);
      }
    }
    this.history.push(createStateSnapshotCommand(before, this.snapshotState()));
    this.notifyChange();
    this.requestRender();
  }

  duplicateSelected(): void {
    if (this.selectedIds.size === 0) return;
    const before = this.snapshotState();
    const offset = 24 / this.doc.viewport.zoom;
    const newIds = new Set<string>();

    for (const s of [...this.doc.strokes]) {
      if (!this.selectedIds.has(s.id)) continue;
      const c = cloneStroke(s);
      c.id = generateId();
      c.points = c.points.map((p) => [round2(p[0] + offset), round2(p[1] + offset), p[2]]);
      c.bbox = computeBBox(c.points, c.tool === "fill" ? 2 : c.width);
      this.doc.strokes.push(c);
      newIds.add(c.id);
    }

    for (const t of [...this.getTexts()]) {
      if (!this.selectedIds.has(t.id)) continue;
      const c = cloneText(t);
      c.id = generateId();
      c.x = round2(c.x + offset);
      c.y = round2(c.y + offset);
      c.bbox = computeTextBBox(c);
      this.getTexts().push(c);
      newIds.add(c.id);
    }

    for (const im of [...this.getImages()]) {
      if (!this.selectedIds.has(im.id)) continue;
      const c = cloneImage(im);
      c.id = generateId();
      c.x = round2(c.x + offset);
      c.y = round2(c.y + offset);
      c.bbox = computeImageBBox(c);
      this.getImages().push(c);
      newIds.add(c.id);
    }

    this.history.push(createStateSnapshotCommand(before, this.snapshotState()));
    this.selectedIds = newIds;
    this.emitSelection();
    this.notifyChange();
    this.requestRender();
  }

  deleteSelected(): void {
    if (this.selectedIds.size === 0) return;
    const before = this.snapshotState();
    this.doc.strokes = this.doc.strokes.filter((s) => !this.selectedIds.has(s.id));
    this.doc.texts = this.getTexts().filter((t) => !this.selectedIds.has(t.id));
    this.doc.images = this.getImages().filter((im) => !this.selectedIds.has(im.id));
    this.history.push(createStateSnapshotCommand(before, this.snapshotState()));
    this.clearSelection();
    this.notifyChange();
    this.requestRender();
  }

  bringSelectedToFront(): void {
    if (this.selectedIds.size === 0) return;
    const before = this.snapshotState();
    const others = this.doc.strokes.filter((s) => !this.selectedIds.has(s.id));
    const selected = this.doc.strokes.filter((s) => this.selectedIds.has(s.id));
    const otherTexts = this.getTexts().filter((t) => !this.selectedIds.has(t.id));
    const selectedTexts = this.getTexts().filter((t) => this.selectedIds.has(t.id));
    const otherImages = this.getImages().filter((im) => !this.selectedIds.has(im.id));
    const selectedImages = this.getImages().filter((im) => this.selectedIds.has(im.id));

    let maxOtherLayer = 1;
    for (const s of others) maxOtherLayer = Math.max(maxOtherLayer, getStrokeLayer(s));
    for (const t of otherTexts) maxOtherLayer = Math.max(maxOtherLayer, t.layer ?? 1);
    for (const im of otherImages) maxOtherLayer = Math.max(maxOtherLayer, im.layer ?? 0);

    const allTop =
      selected.every((s) => getStrokeLayer(s) >= maxOtherLayer) &&
      selectedTexts.every((t) => (t.layer ?? 1) >= maxOtherLayer) &&
      selectedImages.every((im) => (im.layer ?? 0) >= maxOtherLayer);
    const targetLayer = allTop ? maxOtherLayer + 1 : maxOtherLayer;

    for (const s of selected) s.layer = targetLayer;
    for (const t of selectedTexts) t.layer = targetLayer;
    for (const im of selectedImages) im.layer = targetLayer;

    this.doc.strokes = [...others, ...selected];
    this.doc.texts = [...otherTexts, ...selectedTexts];
    this.doc.images = [...otherImages, ...selectedImages];
    this.history.push(createStateSnapshotCommand(before, this.snapshotState()));
    this.notifyChange();
    this.requestRender();
    this.callbacks.onShowToast?.("上の層（前面）へ移動");
  }

  sendSelectedToBack(): void {
    if (this.selectedIds.size === 0) return;
    const before = this.snapshotState();
    const others = this.doc.strokes.filter((s) => !this.selectedIds.has(s.id));
    const selected = this.doc.strokes.filter((s) => this.selectedIds.has(s.id));
    const otherTexts = this.getTexts().filter((t) => !this.selectedIds.has(t.id));
    const selectedTexts = this.getTexts().filter((t) => this.selectedIds.has(t.id));
    const otherImages = this.getImages().filter((im) => !this.selectedIds.has(im.id));
    const selectedImages = this.getImages().filter((im) => this.selectedIds.has(im.id));

    let minOtherLayer = 0;
    for (const s of others) minOtherLayer = Math.min(minOtherLayer, getStrokeLayer(s));
    for (const t of otherTexts) minOtherLayer = Math.min(minOtherLayer, t.layer ?? 1);
    for (const im of otherImages) minOtherLayer = Math.min(minOtherLayer, im.layer ?? 0);

    const allBottom =
      selected.every((s) => getStrokeLayer(s) <= minOtherLayer) &&
      selectedTexts.every((t) => (t.layer ?? 1) <= minOtherLayer) &&
      selectedImages.every((im) => (im.layer ?? 0) <= minOtherLayer);
    const targetLayer = allBottom ? minOtherLayer - 1 : minOtherLayer;

    for (const s of selected) s.layer = targetLayer;
    for (const t of selectedTexts) t.layer = targetLayer;
    for (const im of selectedImages) im.layer = targetLayer;

    this.doc.strokes = [...selected, ...others];
    this.doc.texts = [...selectedTexts, ...otherTexts];
    this.doc.images = [...selectedImages, ...otherImages];
    this.history.push(createStateSnapshotCommand(before, this.snapshotState()));
    this.notifyChange();
    this.requestRender();
    this.callbacks.onShowToast?.("下の層（背面）へ移動");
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
    const bbox = combineAllBBoxes([
      ...this.doc.strokes.map((s) => s.bbox),
      ...this.getTexts().map((t) => t.bbox),
      ...this.getImages().map((im) => im.bbox),
    ]);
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
