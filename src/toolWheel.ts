import { setIcon } from "obsidian";
import { renderColorWheel } from "./colorWheel";
import {
  BrushType,
  extractLinkTarget,
  generateId,
  PenPreset,
  ShapeType,
  TextItem,
  ToolSlot,
  Viewport,
} from "./types";

export interface SketchUICallbacks {
  onSelectTool: (slot: ToolSlot) => void;
  onToolUpdated: (slot: ToolSlot, allSlots: ToolSlot[]) => void;
  onPresetsUpdated: (presets: PenPreset[]) => void;
  onUndo: () => void;
  onRedo: () => void;
  onTogglePalmRejection: () => boolean;
  onCycleBackground: () => string;
  onFitView: () => void;
  onResetRotation: () => void;
  onExportSVG: () => void;
  onAddTextAt: (text: string, x: number, y: number, width?: number) => void;
  onEditText: (id: string, text: string) => void;
  onSetEditingTextId: (id: string | null) => void;
  getTextScreenGeometry: (
    wx: number,
    wy: number,
    worldFontSize: number,
    worldWidth?: number
  ) => { sx: number; sy: number; pxFontSize: number; pxWidth: number; isDark: boolean };
  onPickImageFile: (file: File) => void;
  onOpenLink: (link: { type: "wikilink" | "url"; target: string }) => void;
  onSelectionColor: (color: string) => void;
  onSelectionWidthScale: (factor: number) => void;
  onSelectionBringFront: () => void;
  onSelectionSendBack: () => void;
  onSelectionDuplicate: () => void;
  onSelectionDelete: () => void;
  onSelectionClear: () => void;
}

const TOOL_ICONS: Record<string, string> = {
  pen: "pen-tool",
  pencil: "pencil",
  marker: "highlighter",
  fill: "paint-bucket",
  eraser: "eraser",
  lasso: "lasso",
  text: "type",
  rect: "square",
  ellipse: "circle",
  line: "minus",
};

type TopBarMode = "wheel" | "lasso" | "nudge" | "text" | ShapeType;

const LASSO_VIRTUAL_SLOT: ToolSlot = {
  id: "top-lasso",
  kind: "lasso",
  label: "選択",
  icon: "lasso",
  color: "#3b82f6",
  width: 2.0,
  opacity: 1.0,
  smoothing: 0,
  pressureSensitivity: 0,
};

function blockSidebarSwipe(el: HTMLElement): void {
  const stop = (e: Event) => {
    e.stopPropagation();
  };
  el.addEventListener("touchstart", stop, { passive: true });
  el.addEventListener("touchmove", stop, { passive: true });
  el.addEventListener("touchend", stop, { passive: true });
  el.addEventListener("pointerdown", stop);
  el.addEventListener("pointermove", stop);
}

export class SketchOverlayUI {
  private container: HTMLElement;
  private slots: ToolSlot[];
  private presets: PenPreset[];
  private activeIndex = 0;
  private topMode: TopBarMode = "wheel";
  private lastShape: ShapeType = "rect";
  private callbacks: SketchUICallbacks;
  private wheelSide: "left" | "right";

  // Rotatable wheel state
  private wheelEl!: HTMLElement;
  private wheelAngleOffset = 0;
  private slotButtons: HTMLElement[] = [];
  private wheelDragPointerId: number | null = null;
  private wheelDragLastY = 0;
  private wheelDragDist = 0;
  private suppressNextSlotClick = false;

  private inspectorEl!: HTMLElement;
  private inspectorOpen = false;
  private centerDotEl!: HTMLElement;

  private undoBtn!: HTMLButtonElement;
  private redoBtn!: HTMLButtonElement;
  private selectBtn!: HTMLButtonElement;
  private nudgeBtn!: HTMLButtonElement;
  private textBtn!: HTMLButtonElement;
  private shapeBtn!: HTMLButtonElement;
  private shapeMenuEl!: HTMLElement;
  private shapeMenuOpen = false;
  private palmBtn!: HTMLButtonElement;
  private bgBtn!: HTMLButtonElement;
  private zoomBtn!: HTMLButtonElement;
  private rotBtn!: HTMLButtonElement;

  private selectionBarEl!: HTMLElement;
  private selectionCountEl!: HTMLElement;
  private selectionPaletteEl!: HTMLElement;
  private selectionColorDotEl!: HTMLElement;
  private selectionPaletteOpen = false;
  private selectionColorHex = "#3d7ec2";
  private editTextBtn!: HTMLButtonElement;
  private openLinkBtn!: HTMLButtonElement;
  private currentSelectedText: TextItem | null = null;

  private textModalEl!: HTMLElement;
  private textAreaEl!: HTMLTextAreaElement;
  private editingTextId: string | null = null;
  private pendingTextPos: { x: number; y: number; width?: number } | null = null;

  private toastEl!: HTMLElement;
  private toastTimer: number | null = null;

  constructor(
    container: HTMLElement,
    slots: ToolSlot[],
    presets: PenPreset[],
    wheelSide: "left" | "right",
    palmRejection: boolean,
    callbacks: SketchUICallbacks
  ) {
    this.container = container;
    this.slots = slots.map((s) => ({ ...s }));
    this.presets = presets.map((p) => ({ ...p }));
    this.wheelSide = wheelSide;
    this.callbacks = callbacks;

    blockSidebarSwipe(this.container);

    this.buildTopBar(palmRejection);
    this.buildToolWheel();
    this.buildInspector();
    this.buildSelectionBar();
    this.buildTextModal();
    this.toastEl = this.container.createDiv({ cls: "isketch-toast" });

    this.refreshWheelState();
  }

  getActiveSlot(): ToolSlot {
    if (this.topMode === "lasso") return LASSO_VIRTUAL_SLOT;
    const base = this.slots[this.activeIndex];
    if (this.topMode === "nudge") {
      return { ...base, id: "top-nudge", kind: "nudge", label: "ナッジ" };
    }
    if (this.topMode === "text") {
      return { ...base, id: "top-text", kind: "text", label: "テキスト" };
    }
    if (this.topMode === "rect" || this.topMode === "ellipse" || this.topMode === "line") {
      return {
        ...base,
        id: `top-${this.topMode}`,
        kind: this.topMode,
        label: this.topMode === "rect" ? "四角" : this.topMode === "ellipse" ? "丸" : "直線",
      };
    }
    return base;
  }

  private setTopMode(mode: TopBarMode): void {
    this.topMode = mode;
    this.selectBtn.toggleClass("is-active", mode === "lasso");
    this.nudgeBtn.toggleClass("is-active", mode === "nudge");
    this.textBtn.toggleClass("is-active", mode === "text");
    this.shapeBtn.toggleClass(
      "is-active",
      mode === "rect" || mode === "ellipse" || mode === "line"
    );
    if (mode !== "wheel") {
      this.toggleInspector(false);
    }
    this.shapeMenuOpen = false;
    this.shapeMenuEl?.addClass("is-hidden");
    this.refreshWheelState();
    this.callbacks.onSelectTool(this.getActiveSlot());
  }

  selectToolByIndex(index: number): void {
    if (index < 0 || index >= this.slots.length) return;
    if (this.topMode === "wheel" && this.activeIndex === index) {
      this.toggleInspector();
      return;
    }
    this.activeIndex = index;
    this.setTopMode("wheel");
    this.rebuildInspectorBody();
  }

  enterSelectMode(): void {
    this.setTopMode("lasso");
  }

  toggleSelectMode(): void {
    if (this.topMode === "lasso") {
      this.setTopMode("wheel");
    } else {
      this.setTopMode("lasso");
    }
  }

  openTextModalAt(x: number, y: number, width?: number): void {
    this.pendingTextPos = { x, y, width };
    const geom = this.callbacks.getTextScreenGeometry(x, y, 20, width);
    this.openInlineTextEditor(null, "", geom, undefined);
  }

  openTextEditorForItem(t: TextItem): void {
    const geom = this.callbacks.getTextScreenGeometry(
      t.x,
      t.y,
      t.fontSize,
      t.width ?? t.bbox[2] - t.bbox[0]
    );
    this.openInlineTextEditor(t.id, t.text, geom, t.color);
  }

  updateHistoryState(canUndo: boolean, canRedo: boolean): void {
    this.undoBtn.disabled = !canUndo;
    this.redoBtn.disabled = !canRedo;
  }

  updateViewportState(vp: Viewport): void {
    const pct = Math.round(vp.zoom * 100);
    this.zoomBtn.setText(`${pct}%`);
    const deg = Math.round(((vp.rotation * 180) / Math.PI) % 360);
    const norm = deg > 180 ? deg - 360 : deg < -180 ? deg + 360 : deg;
    if (Math.abs(norm) >= 1) {
      this.rotBtn.setText(`${norm}°`);
      this.rotBtn.removeClass("is-hidden");
    } else {
      this.rotBtn.addClass("is-hidden");
    }
  }

  updateSelectionCount(count: number, selectedText: TextItem | null): void {
    this.currentSelectedText = selectedText;
    if (count > 0) {
      this.selectionCountEl.setText(`${count} 個`);
      this.selectionBarEl.removeClass("is-hidden");
      this.editTextBtn.toggleClass("is-hidden", selectedText === null);
      const link = selectedText ? extractLinkTarget(selectedText.text) : null;
      this.openLinkBtn.toggleClass("is-hidden", link === null);
    } else {
      this.selectionBarEl.addClass("is-hidden");
      this.selectionPaletteOpen = false;
      this.selectionPaletteEl.addClass("is-hidden");
    }
  }

  showToast(message: string): void {
    this.toastEl.setText(message);
    this.toastEl.addClass("is-visible");
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.removeClass("is-visible");
      this.toastTimer = null;
    }, 1200);
  }

  private notifyToolChanged(slot: ToolSlot): void {
    this.callbacks.onToolUpdated(
      slot,
      this.slots.map((s) => ({ ...s }))
    );
  }

  // ---- Top Bar (Undo/Redo + Select + Text | Palm/Bg/Zoom/SVG) ----

  private buildTopBar(initialPalmRejection: boolean): void {
    const bar = this.container.createDiv({ cls: "isketch-topbar" });

    const leftGroup = bar.createDiv({ cls: "isketch-bar-group" });
    blockSidebarSwipe(leftGroup);

    this.undoBtn = leftGroup.createEl("button", {
      cls: "isketch-icon-btn",
      attr: { "aria-label": "元に戻す (Ctrl+Z / 2本指タップ)" },
    });
    setIcon(this.undoBtn, "undo-2");
    this.undoBtn.disabled = true;
    this.undoBtn.addEventListener("click", () => this.callbacks.onUndo());

    this.redoBtn = leftGroup.createEl("button", {
      cls: "isketch-icon-btn",
      attr: { "aria-label": "やり直す (Ctrl+Y / 3本指タップ)" },
    });
    setIcon(this.redoBtn, "redo-2");
    this.redoBtn.disabled = true;
    this.redoBtn.addEventListener("click", () => this.callbacks.onRedo());

    // Select (Lasso) toggle button
    this.selectBtn = leftGroup.createEl("button", {
      cls: "isketch-pill-btn",
      attr: { "aria-label": "選択 / なげなわ (L)" },
    });
    const selIc = this.selectBtn.createSpan({ cls: "isketch-btn-icon" });
    setIcon(selIc, "lasso");
    this.selectBtn.createSpan({ text: "選択" });
    this.selectBtn.addEventListener("click", () => this.toggleSelectMode());

    // Concepts-style Nudge button
    this.nudgeBtn = leftGroup.createEl("button", {
      cls: "isketch-icon-btn",
      attr: { "aria-label": "ナッジ（線や塗りをぐにゅっと押して修正）" },
    });
    setIcon(this.nudgeBtn, "pointer");
    this.nudgeBtn.addEventListener("click", () => {
      if (this.topMode === "nudge") {
        this.setTopMode("wheel");
      } else {
        this.setTopMode("nudge");
        this.showToast("ナッジ：線や塗りをドラッグで押して変形");
      }
    });

    // PowerPoint-style Text Box drag mode
    this.textBtn = leftGroup.createEl("button", {
      cls: "isketch-icon-btn",
      attr: { "aria-label": "テキストボックス（ドラッグで枠を描く）" },
    });
    setIcon(this.textBtn, "type");
    this.textBtn.addEventListener("click", () => {
      if (this.topMode === "text") {
        this.setTopMode("wheel");
      } else {
        this.setTopMode("text");
        this.showToast("ドラッグでテキスト枠を描いてください");
      }
    });

    // Shape tool dropdown (Rect / Ellipse / Line)
    this.shapeBtn = leftGroup.createEl("button", {
      cls: "isketch-icon-btn",
      attr: { "aria-label": "図形（四角・丸・直線）" },
    });
    setIcon(this.shapeBtn, "shapes");
    this.shapeBtn.addEventListener("click", () => {
      this.shapeMenuOpen = !this.shapeMenuOpen;
      if (this.shapeMenuOpen) {
        const rootRect = this.container.getBoundingClientRect();
        const btnRect = this.shapeBtn.getBoundingClientRect();
        const left = Math.max(8, btnRect.left - rootRect.left - 12);
        const top = btnRect.bottom - rootRect.top + 8;
        this.shapeMenuEl.style.left = `${left}px`;
        this.shapeMenuEl.style.top = `${top}px`;
      }
      this.shapeMenuEl.toggleClass("is-hidden", !this.shapeMenuOpen);
    });

    // Image insert button (works on mobile too; Ctrl+V also works on PC)
    const imgBtn = leftGroup.createEl("button", {
      cls: "isketch-icon-btn",
      attr: { "aria-label": "画像を挿入（PCはCtrl+Vでも可）" },
    });
    setIcon(imgBtn, "image-plus");
    const fileInput = this.container.createEl("input", {
      type: "file",
      cls: "is-hidden",
      attr: { accept: "image/*" },
    });
    fileInput.addEventListener("change", () => {
      const f = fileInput.files?.[0];
      if (f) this.callbacks.onPickImageFile(f);
      fileInput.value = "";
    });
    imgBtn.addEventListener("click", () => fileInput.click());

    // Shape picker popover right under topbar
    this.shapeMenuEl = this.container.createDiv({
      cls: "isketch-shape-menu is-hidden",
    });
    blockSidebarSwipe(this.shapeMenuEl);
    const shapes: { kind: ShapeType; icon: string; label: string }[] = [
      { kind: "rect", icon: "square", label: "四角" },
      { kind: "ellipse", icon: "circle", label: "丸" },
      { kind: "line", icon: "minus", label: "直線" },
    ];
    for (const sh of shapes) {
      const b = this.shapeMenuEl.createEl("button", {
        cls: "isketch-action-btn",
        attr: { "aria-label": sh.label },
      });
      const ic = b.createSpan({ cls: "isketch-btn-icon" });
      setIcon(ic, sh.icon);
      b.createSpan({ text: sh.label });
      b.addEventListener("click", () => {
        this.lastShape = sh.kind;
        this.setTopMode(sh.kind);
        this.showToast(`${sh.label}モード（ドラッグで描画）`);
      });
    }

    const rightGroup = bar.createDiv({ cls: "isketch-bar-group" });
    blockSidebarSwipe(rightGroup);

    this.palmBtn = rightGroup.createEl("button", {
      cls: "isketch-pill-btn",
      attr: { "aria-label": "パームリジェクション切替（ペン専用 / 指OK）" },
    });
    this.updatePalmBtnUI(initialPalmRejection);
    this.palmBtn.addEventListener("click", () => {
      const enabled = this.callbacks.onTogglePalmRejection();
      this.updatePalmBtnUI(enabled);
      this.showToast(enabled ? "ペン描画モード（指で移動）" : "指でも描画モード");
    });

    this.bgBtn = rightGroup.createEl("button", {
      cls: "isketch-icon-btn",
      attr: { "aria-label": "背景スタイル切替" },
    });
    setIcon(this.bgBtn, "grid");
    this.bgBtn.addEventListener("click", () => {
      const next = this.callbacks.onCycleBackground();
      this.showToast(`背景: ${next}`);
    });

    this.rotBtn = rightGroup.createEl("button", {
      cls: "isketch-pill-btn is-hidden",
      text: "0°",
      attr: { "aria-label": "回転を 0° にリセット" },
    });
    this.rotBtn.addEventListener("click", () => this.callbacks.onResetRotation());

    this.zoomBtn = rightGroup.createEl("button", {
      cls: "isketch-pill-btn",
      text: "100%",
      attr: { "aria-label": "全体を表示 (F)" },
    });
    this.zoomBtn.addEventListener("click", () => this.callbacks.onFitView());

    const exportBtn = rightGroup.createEl("button", {
      cls: "isketch-icon-btn",
      attr: { "aria-label": "SVGとして書き出し" },
    });
    setIcon(exportBtn, "download");
    exportBtn.addEventListener("click", () => this.callbacks.onExportSVG());
  }

  private updatePalmBtnUI(enabled: boolean): void {
    this.palmBtn.empty();
    const iconSpan = this.palmBtn.createSpan({ cls: "isketch-btn-icon" });
    setIcon(iconSpan, enabled ? "pen-line" : "hand");
    this.palmBtn.createSpan({ text: enabled ? "ペン" : "指OK" });
    this.palmBtn.toggleClass("is-active", enabled);
  }

  // ---- Rotatable Concepts Tool Wheel ----

  private buildToolWheel(): void {
    this.wheelEl = this.container.createDiv({
      cls: `isketch-wheel isketch-wheel-${this.wheelSide}`,
    });
    blockSidebarSwipe(this.wheelEl);

    // Subtle circular ring track behind slots
    this.wheelEl.createDiv({ cls: "isketch-wheel-ring" });

    // Center hub button toggles inspector
    const hub = this.wheelEl.createEl("button", {
      cls: "isketch-wheel-hub",
      attr: { "aria-label": "ブラシ・カラーホイール・プリセットを調整" },
    });
    this.centerDotEl = hub.createDiv({ cls: "isketch-wheel-hub-dot" });
    hub.addEventListener("click", () => {
      if (this.topMode !== "wheel") {
        this.setTopMode("wheel");
      }
      this.toggleInspector();
    });

    // Spin the wheel via vertical drag or mouse wheel
    this.wheelEl.addEventListener("pointerdown", (e) => {
      this.wheelDragPointerId = e.pointerId;
      this.wheelDragLastY = e.clientY;
      this.wheelDragDist = 0;
    });
    window.addEventListener("pointermove", (e) => {
      if (this.wheelDragPointerId !== e.pointerId) return;
      const dy = e.clientY - this.wheelDragLastY;
      this.wheelDragLastY = e.clientY;
      this.wheelDragDist += Math.abs(dy);
      if (this.wheelDragDist > 6) {
        this.suppressNextSlotClick = true;
        const dir = this.wheelSide === "left" ? 1 : -1;
        this.wheelAngleOffset += dy * 0.011 * dir;
        this.layoutWheelSlots();
      }
    });
    window.addEventListener("pointerup", (e) => {
      if (this.wheelDragPointerId !== e.pointerId) return;
      this.wheelDragPointerId = null;
      if (this.suppressNextSlotClick) {
        window.setTimeout(() => {
          this.suppressNextSlotClick = false;
        }, 60);
      }
    });
    this.wheelEl.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        const dir = this.wheelSide === "left" ? 1 : -1;
        this.wheelAngleOffset += e.deltaY * 0.0025 * dir;
        this.layoutWheelSlots();
      },
      { passive: false }
    );

    this.slots.forEach((slot, i) => {
      const btn = this.wheelEl.createEl("button", {
        cls: "isketch-wheel-slot",
        attr: { "aria-label": `${slot.label} (${i + 1})`, title: `${slot.label} (${i + 1})` },
      });

      const iconWrap = btn.createDiv({ cls: "isketch-wheel-slot-icon" });
      setIcon(iconWrap, slot.icon ?? TOOL_ICONS[slot.kind]);
      btn.createDiv({ cls: "isketch-wheel-slot-swatch" });

      btn.addEventListener("click", () => {
        if (this.suppressNextSlotClick) return;
        this.selectToolByIndex(i);
      });
      this.slotButtons.push(btn);
    });

    this.layoutWheelSlots();
  }

  private layoutWheelSlots(): void {
    const n = this.slots.length;
    const radius = 82;
    const step = (Math.PI * 2) / Math.max(1, n);
    // Spread slots evenly around the full circle so spinning reveals all tools smoothly!
    const baseAngle = this.wheelSide === "left" ? 0 : Math.PI;

    this.slotButtons.forEach((btn, i) => {
      const rad = baseAngle + (i - Math.floor(n / 2)) * step + this.wheelAngleOffset;
      const x = Math.cos(rad) * radius;
      const y = Math.sin(rad) * radius;
      btn.style.setProperty("--tx", `${x.toFixed(1)}px`);
      btn.style.setProperty("--ty", `${y.toFixed(1)}px`);
      btn.style.setProperty("--push-x", `${(Math.cos(rad) * 14).toFixed(1)}px`);
      btn.style.setProperty("--push-y", `${(Math.sin(rad) * 14).toFixed(1)}px`);

      // Fade slots smoothly when spun off-edge behind the screen border
      const vis = this.wheelSide === "left" ? Math.cos(rad) : -Math.cos(rad);
      const opacity = vis < -0.35 ? 0.15 : vis < 0 ? 0.55 : 1.0;
      btn.style.opacity = String(opacity);
      btn.style.pointerEvents = vis < -0.45 ? "none" : "auto";
    });
  }

  private refreshWheelState(): void {
    const active = this.slots[this.activeIndex];
    this.slotButtons.forEach((btn, i) => {
      const slot = this.slots[i];
      btn.toggleClass("is-selected", this.topMode === "wheel" && i === this.activeIndex);
      const swatch = btn.querySelector(".isketch-wheel-slot-swatch") as HTMLElement | null;
      if (swatch) {
        swatch.style.backgroundColor = slot.color;
      }
    });

    this.centerDotEl.style.backgroundColor = active.color;
    const dotSize =
      active.kind === "fill" ? 24 : Math.min(28, Math.max(8, active.width * 1.4));
    this.centerDotEl.style.width = `${dotSize}px`;
    this.centerDotEl.style.height = `${dotSize}px`;
    this.centerDotEl.style.opacity = String(Math.max(0.35, active.opacity));
  }

  // ---- Brush Inspector with Circular Color Wheel & Presets ----

  private buildInspector(): void {
    this.inspectorEl = this.container.createDiv({
      cls: `isketch-inspector isketch-inspector-${this.wheelSide} is-hidden`,
    });
    blockSidebarSwipe(this.inspectorEl);
    this.rebuildInspectorBody();
  }

  private toggleInspector(force?: boolean): void {
    this.inspectorOpen = force ?? !this.inspectorOpen;
    this.inspectorEl.toggleClass("is-hidden", !this.inspectorOpen);
    if (this.inspectorOpen) {
      this.rebuildInspectorBody();
    }
  }

  private rebuildInspectorBody(): void {
    this.inspectorEl.empty();
    const slot = this.slots[this.activeIndex];

    const header = this.inspectorEl.createDiv({ cls: "isketch-inspector-header" });
    header.createSpan({ text: slot.label, cls: "isketch-inspector-title" });
    const closeBtn = header.createEl("button", {
      cls: "isketch-icon-btn isketch-icon-btn-sm",
      attr: { "aria-label": "閉じる" },
    });
    setIcon(closeBtn, "x");
    closeBtn.addEventListener("click", () => this.toggleInspector(false));

    if (slot.kind === "eraser") {
      this.createSlider(
        `太さ`,
        `${slot.width.toFixed(1)}`,
        4,
        48,
        0.5,
        slot.width,
        (val, labelEl) => {
          slot.width = val;
          labelEl.setText(`太さ: ${slot.width.toFixed(1)}`);
          this.refreshWheelState();
          this.notifyToolChanged(slot);
        }
      );
      this.inspectorEl.createDiv({
        cls: "isketch-inspector-hint",
        text: "なぞった部分だけを綺麗に切り抜きます（範囲塗りは輪郭をなぞると消えます）。",
      });
      return;
    }

    // Presets
    this.buildPresetSection(slot);

    // Circular Color Wheel!
    renderColorWheel(this.inspectorEl, slot.color, 184, (hex) => {
      slot.color = hex;
      this.refreshWheelState();
      this.rebuildInspectorBody();
      this.notifyToolChanged(slot);
    });

    const customRow = this.inspectorEl.createDiv({ cls: "isketch-custom-color-row" });
    customRow.createSpan({ text: "カスタム色" });
    const picker = customRow.createEl("input", {
      type: "color",
      attr: { value: slot.color },
    });
    picker.addEventListener("input", () => {
      slot.color = picker.value;
      this.refreshWheelState();
      this.notifyToolChanged(slot);
    });

    if (slot.kind !== "fill") {
      this.createSlider(
        `太さ`,
        `${slot.width.toFixed(1)}`,
        slot.kind === "marker" ? 4 : 0.8,
        slot.kind === "marker" ? 48 : 24,
        0.4,
        slot.width,
        (val, labelEl) => {
          slot.width = val;
          labelEl.setText(`太さ: ${slot.width.toFixed(1)}`);
          this.refreshWheelState();
          this.notifyToolChanged(slot);
        }
      );
    }

    this.createSlider(
      `不透明度`,
      `${Math.round(slot.opacity * 100)}%`,
      0.1,
      1.0,
      0.05,
      slot.opacity,
      (val, labelEl) => {
        slot.opacity = val;
        labelEl.setText(`不透明度: ${Math.round(slot.opacity * 100)}%`);
        this.refreshWheelState();
        this.notifyToolChanged(slot);
      }
    );

    this.createSlider(
      `平滑化`,
      `${Math.round(slot.smoothing * 100)}%`,
      0,
      1.0,
      0.05,
      slot.smoothing,
      (val, labelEl) => {
        slot.smoothing = val;
        labelEl.setText(`平滑化: ${Math.round(slot.smoothing * 100)}%`);
        this.notifyToolChanged(slot);
      }
    );

    if (slot.kind !== "fill") {
      this.createSlider(
        `筆圧感度`,
        `${Math.round(slot.pressureSensitivity * 100)}%`,
        0,
        1.0,
        0.05,
        slot.pressureSensitivity,
        (val, labelEl) => {
          slot.pressureSensitivity = val;
          labelEl.setText(`筆圧感度: ${Math.round(slot.pressureSensitivity * 100)}%`);
          this.notifyToolChanged(slot);
        }
      );
    }
  }

  private buildPresetSection(slot: ToolSlot): void {
    const section = this.inspectorEl.createDiv({ cls: "isketch-presets-section" });
    const topRow = section.createDiv({ cls: "isketch-presets-header" });
    topRow.createSpan({ text: "プリセット", cls: "isketch-presets-label" });

    const saveBtn = topRow.createEl("button", {
      cls: "isketch-preset-save-btn",
      text: "＋ 今を保存",
      attr: { "aria-label": "現在の設定をプリセットに追加" },
    });
    saveBtn.addEventListener("click", () => {
      const defaultName =
        slot.kind === "fill"
          ? `塗り ${Math.round(slot.opacity * 100)}%`
          : `${slot.label} ${slot.width.toFixed(1)}`;
      const newPreset: PenPreset = {
        id: generateId(),
        name: defaultName,
        kind: slot.kind as BrushType,
        color: slot.color,
        width: slot.width,
        opacity: slot.opacity,
        smoothing: slot.smoothing,
        pressureSensitivity: slot.pressureSensitivity,
      };
      this.presets.push(newPreset);
      this.callbacks.onPresetsUpdated(this.presets.map((p) => ({ ...p })));
      this.rebuildInspectorBody();
      this.showToast(`プリセット保存: ${defaultName}`);
    });

    const relevant = this.presets.filter((p) =>
      slot.kind === "fill" ? p.kind === "fill" : p.kind !== "fill"
    );

    const list = section.createDiv({ cls: "isketch-presets-list" });
    for (const preset of relevant) {
      const chip = list.createDiv({ cls: "isketch-preset-chip" });
      const applyBtn = chip.createEl("button", {
        cls: "isketch-preset-apply",
        attr: { title: `${preset.name} を適用` },
      });
      const dot = applyBtn.createSpan({ cls: "isketch-preset-dot" });
      dot.style.backgroundColor = preset.color;
      dot.style.opacity = String(Math.max(0.35, preset.opacity));
      applyBtn.createSpan({ text: preset.name });
      applyBtn.addEventListener("click", () => {
        slot.kind = preset.kind;
        slot.color = preset.color;
        slot.width = preset.width;
        slot.opacity = preset.opacity;
        slot.smoothing = preset.smoothing;
        slot.pressureSensitivity = preset.pressureSensitivity;
        this.refreshWheelState();
        this.rebuildInspectorBody();
        this.notifyToolChanged(slot);
        this.showToast(`適用: ${preset.name}`);
      });

      const delBtn = chip.createEl("button", {
        cls: "isketch-preset-del",
        text: "×",
        attr: { "aria-label": `${preset.name} を削除` },
      });
      delBtn.addEventListener("click", () => {
        this.presets = this.presets.filter((p) => p.id !== preset.id);
        this.callbacks.onPresetsUpdated(this.presets.map((p) => ({ ...p })));
        this.rebuildInspectorBody();
      });
    }
  }

  private createSlider(
    title: string,
    initialDisplay: string,
    min: number,
    max: number,
    step: number,
    value: number,
    onChange: (val: number, labelEl: HTMLElement) => void
  ): void {
    const row = this.inspectorEl.createDiv({ cls: "isketch-slider-row" });
    const labelEl = row.createSpan({ text: `${title}: ${initialDisplay}` });
    const slider = row.createEl("input", {
      type: "range",
      cls: "isketch-range-input",
      attr: {
        min: String(min),
        max: String(max),
        step: String(step),
        value: String(value),
      },
    });
    blockSidebarSwipe(slider);
    slider.addEventListener("input", () => {
      onChange(parseFloat(slider.value), labelEl);
    });
  }

  // ---- Selection Action Bar & Color Wheel Popup ----

  private buildSelectionBar(): void {
    this.selectionPaletteEl = this.container.createDiv({
      cls: "isketch-selection-palette is-hidden",
    });
    blockSidebarSwipe(this.selectionPaletteEl);
    this.rebuildSelectionPalette();

    this.selectionBarEl = this.container.createDiv({
      cls: "isketch-selection-bar is-hidden",
    });
    blockSidebarSwipe(this.selectionBarEl);

    this.selectionCountEl = this.selectionBarEl.createSpan({
      cls: "isketch-selection-count",
      text: "0 個",
    });

    const colorBtn = this.selectionBarEl.createEl("button", {
      cls: "isketch-action-btn",
      attr: { "aria-label": "色を変更（カラーホイール開閉）" },
    });
    this.selectionColorDotEl = colorBtn.createSpan({ cls: "isketch-selection-color-dot" });
    this.selectionColorDotEl.style.backgroundColor = this.selectionColorHex;
    colorBtn.createSpan({ text: "色" });
    colorBtn.addEventListener("click", () => this.toggleSelectionPalette());

    const addActionBtn = (
      iconName: string,
      label: string,
      aria: string,
      extraCls: string,
      onClick: () => void
    ): HTMLButtonElement => {
      const btn = this.selectionBarEl.createEl("button", {
        cls: `isketch-action-btn ${extraCls}`.trim(),
        attr: { "aria-label": aria },
      });
      const ic = btn.createSpan({ cls: "isketch-btn-icon" });
      setIcon(ic, iconName);
      if (label) btn.createSpan({ text: label });
      btn.addEventListener("click", onClick);
      return btn;
    };

    this.openLinkBtn = addActionBtn(
      "external-link",
      "開く",
      "リンク先のノート・URLを開く",
      "isketch-btn-link is-hidden",
      () => {
        if (!this.currentSelectedText) return;
        const link = extractLinkTarget(this.currentSelectedText.text);
        if (link) this.callbacks.onOpenLink(link);
      }
    );

    this.editTextBtn = addActionBtn(
      "pencil",
      "編集",
      "テキストを直接編集",
      "is-hidden",
      () => {
        if (!this.currentSelectedText) return;
        const t = this.currentSelectedText;
        const geom = this.callbacks.getTextScreenGeometry(
          t.x,
          t.y,
          t.fontSize,
          t.width ?? t.bbox[2] - t.bbox[0]
        );
        this.openInlineTextEditor(t.id, t.text, geom, t.color);
      }
    );

    addActionBtn("arrow-up-to-line", "上へ", "上の層（前面）へ移動", "", () =>
      this.callbacks.onSelectionBringFront()
    );
    addActionBtn("arrow-down-to-line", "下へ", "下の層（背面）へ移動", "", () =>
      this.callbacks.onSelectionSendBack()
    );
    addActionBtn("minus", "細", "細く / 小さく", "", () =>
      this.callbacks.onSelectionWidthScale(0.85)
    );
    addActionBtn("plus", "太", "太く / 大きく", "", () =>
      this.callbacks.onSelectionWidthScale(1.2)
    );
    addActionBtn("copy", "複製", "複製", "", () =>
      this.callbacks.onSelectionDuplicate()
    );
    addActionBtn("trash-2", "削除", "削除 (Delete)", "isketch-btn-danger", () =>
      this.callbacks.onSelectionDelete()
    );
    addActionBtn("x", "", "選択解除 (Esc)", "", () =>
      this.callbacks.onSelectionClear()
    );
  }

  private rebuildSelectionPalette(): void {
    this.selectionPaletteEl.empty();
    renderColorWheel(this.selectionPaletteEl, this.selectionColorHex, 176, (hex) => {
      this.selectionColorHex = hex;
      this.selectionColorDotEl.style.backgroundColor = hex;
      this.callbacks.onSelectionColor(hex);
      this.toggleSelectionPalette(false);
    });

    const customRow = this.selectionPaletteEl.createDiv({ cls: "isketch-custom-color-row" });
    customRow.createSpan({ text: "カスタム色" });
    const picker = customRow.createEl("input", {
      type: "color",
      attr: { value: this.selectionColorHex },
    });
    picker.addEventListener("input", () => {
      this.selectionColorHex = picker.value;
      this.selectionColorDotEl.style.backgroundColor = picker.value;
      this.callbacks.onSelectionColor(picker.value);
    });
  }

  private toggleSelectionPalette(force?: boolean): void {
    this.selectionPaletteOpen = force ?? !this.selectionPaletteOpen;
    if (this.selectionPaletteOpen) {
      this.rebuildSelectionPalette();
    }
    this.selectionPaletteEl.toggleClass("is-hidden", !this.selectionPaletteOpen);
  }

  // ---- Direct On-Canvas Inline Text Editor (no popup modal!) ----

  isInlineTextEditing(): boolean {
    return !this.textModalEl.hasClass("is-hidden");
  }

  commitInlineTextIfOpen(): boolean {
    if (!this.isInlineTextEditing()) return false;
    this.submitInlineText();
    return true;
  }

  private buildTextModal(): void {
    this.textModalEl = this.container.createDiv({
      cls: "isketch-inline-editor-wrap is-hidden",
    });
    blockSidebarSwipe(this.textModalEl);

    this.textAreaEl = this.textModalEl.createEl("textarea", {
      cls: "isketch-inline-editor",
      attr: {
        rows: "2",
        placeholder: "直接入力（[[ノート名]]でリンク）",
      },
    });
    this.textAreaEl.addEventListener("input", () => {
      this.textAreaEl.style.height = "auto";
      this.textAreaEl.style.height = `${Math.max(36, this.textAreaEl.scrollHeight)}px`;
    });
    this.textAreaEl.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        this.submitInlineText();
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.cancelInlineText();
      }
    });

    const bar = this.textModalEl.createDiv({ cls: "isketch-inline-editor-bar" });
    const cancelBtn = bar.createEl("button", {
      cls: "isketch-inline-mini-btn",
      text: "×",
      attr: { "aria-label": "キャンセル (Esc)" },
    });
    cancelBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.cancelInlineText();
    });
    const okBtn = bar.createEl("button", {
      cls: "isketch-inline-mini-btn is-primary",
      text: "✓ 確定",
      attr: { "aria-label": "確定 (Ctrl+Enter / 枠外タップ)" },
    });
    okBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.submitInlineText();
    });
  }

  private openInlineTextEditor(
    editId: string | null,
    initialText: string,
    geom: { sx: number; sy: number; pxFontSize: number; pxWidth: number; isDark: boolean },
    textColor?: string
  ): void {
    this.editingTextId = editId;
    this.callbacks.onSetEditingTextId(editId);

    const left = Math.max(12, Math.min(this.container.clientWidth - 140, geom.sx));
    const top = Math.max(56, Math.min(this.container.clientHeight - 80, geom.sy));
    const width = Math.max(140, Math.min(this.container.clientWidth - left - 12, geom.pxWidth));

    this.textModalEl.style.left = `${left}px`;
    this.textModalEl.style.top = `${top}px`;
    this.textModalEl.style.width = `${width}px`;
    this.textAreaEl.style.fontSize = `${Math.max(13, Math.min(64, geom.pxFontSize))}px`;
    this.textAreaEl.style.color = textColor ?? (geom.isDark ? "#f3f4f6" : "#1c1b1a");
    this.textAreaEl.value = initialText;
    this.textModalEl.removeClass("is-hidden");

    this.textAreaEl.style.height = "auto";
    this.textAreaEl.style.height = `${Math.max(36, this.textAreaEl.scrollHeight)}px`;

    window.setTimeout(() => {
      this.textAreaEl.focus();
      this.textAreaEl.setSelectionRange(initialText.length, initialText.length);
    }, 20);
  }

  private cancelInlineText(): void {
    this.textModalEl.addClass("is-hidden");
    this.editingTextId = null;
    this.pendingTextPos = null;
    this.callbacks.onSetEditingTextId(null);
  }

  private submitInlineText(): void {
    const val = this.textAreaEl.value;
    const editId = this.editingTextId;
    const pos = this.pendingTextPos;
    this.textModalEl.addClass("is-hidden");
    this.editingTextId = null;
    this.pendingTextPos = null;
    this.callbacks.onSetEditingTextId(null);

    if (editId) {
      this.callbacks.onEditText(editId, val);
    } else if (val.trim() && pos) {
      this.enterSelectMode();
      this.callbacks.onAddTextAt(val, pos.x, pos.y, pos.width);
    }
  }
}
