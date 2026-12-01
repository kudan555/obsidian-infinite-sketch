import { setIcon } from "obsidian";
import { COPIC_PALETTE, ToolSlot, Viewport } from "./types";

export interface SketchUICallbacks {
  onSelectTool: (slot: ToolSlot) => void;
  onToolUpdated: (slot: ToolSlot) => void;
  onUndo: () => void;
  onRedo: () => void;
  onTogglePalmRejection: () => boolean;
  onCycleBackground: () => string;
  onFitView: () => void;
  onResetRotation: () => void;
  onExportSVG: () => void;
  onSelectionColor: (color: string) => void;
  onSelectionWidthScale: (factor: number) => void;
  onSelectionDuplicate: () => void;
  onSelectionDelete: () => void;
  onSelectionClear: () => void;
}

const TOOL_ICONS: Record<ToolSlot["kind"], string> = {
  pen: "pen-tool",
  pencil: "pencil",
  marker: "highlighter",
  eraser: "eraser",
  lasso: "lasso",
};

/**
 * Stop touch/pointer propagation so Obsidian Mobile's edge-swipe sidebar
 * never triggers while dragging sliders or interacting with canvas controls.
 */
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
  private activeIndex = 0;
  private callbacks: SketchUICallbacks;
  private wheelSide: "left" | "right";

  private wheelEl!: HTMLElement;
  private slotButtons: HTMLElement[] = [];
  private inspectorEl!: HTMLElement;
  private inspectorOpen = false;
  private centerDotEl!: HTMLElement;

  private undoBtn!: HTMLButtonElement;
  private redoBtn!: HTMLButtonElement;
  private palmBtn!: HTMLButtonElement;
  private bgBtn!: HTMLButtonElement;
  private zoomBtn!: HTMLButtonElement;
  private rotBtn!: HTMLButtonElement;

  private selectionBarEl!: HTMLElement;
  private selectionCountEl!: HTMLElement;
  private toastEl!: HTMLElement;
  private toastTimer: number | null = null;

  constructor(
    container: HTMLElement,
    slots: ToolSlot[],
    wheelSide: "left" | "right",
    palmRejection: boolean,
    callbacks: SketchUICallbacks
  ) {
    this.container = container;
    this.slots = slots.map((s) => ({ ...s }));
    this.wheelSide = wheelSide;
    this.callbacks = callbacks;

    // Prevent Obsidian Mobile swipe-to-open sidebars anywhere inside the sketch view
    blockSidebarSwipe(this.container);

    this.buildTopBar(palmRejection);
    this.buildToolWheel();
    this.buildInspector();
    this.buildSelectionBar();
    this.toastEl = this.container.createDiv({ cls: "isketch-toast" });

    this.refreshWheelState();
  }

  getActiveSlot(): ToolSlot {
    return this.slots[this.activeIndex];
  }

  selectToolByIndex(index: number): void {
    if (index < 0 || index >= this.slots.length) return;
    if (this.activeIndex === index) {
      this.toggleInspector();
      return;
    }
    this.activeIndex = index;
    this.refreshWheelState();
    this.rebuildInspectorBody();
    this.callbacks.onSelectTool(this.slots[this.activeIndex]);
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

  updateSelectionCount(count: number): void {
    if (count > 0) {
      this.selectionCountEl.setText(`${count} 本選択`);
      this.selectionBarEl.removeClass("is-hidden");
    } else {
      this.selectionBarEl.addClass("is-hidden");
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
      attr: { "aria-label": "背景スタイル切替（紙/グリッド/ドット/ダーク）" },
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

  private buildToolWheel(): void {
    this.wheelEl = this.container.createDiv({
      cls: `isketch-wheel isketch-wheel-${this.wheelSide}`,
    });
    blockSidebarSwipe(this.wheelEl);

    const hub = this.wheelEl.createEl("button", {
      cls: "isketch-wheel-hub",
      attr: { "aria-label": "ブラシ・色・太さを調整" },
    });
    this.centerDotEl = hub.createDiv({ cls: "isketch-wheel-hub-dot" });
    hub.addEventListener("click", () => this.toggleInspector());

    const total = this.slots.length;
    const startDeg = this.wheelSide === "left" ? -68 : 248;
    const endDeg = this.wheelSide === "left" ? 68 : 112;
    const radius = 74;

    this.slots.forEach((slot, i) => {
      const t = total > 1 ? i / (total - 1) : 0.5;
      const deg = startDeg + (endDeg - startDeg) * t;
      const rad = (deg * Math.PI) / 180;
      const x = Math.cos(rad) * radius;
      const y = Math.sin(rad) * radius;

      const btn = this.wheelEl.createEl("button", {
        cls: "isketch-wheel-slot",
        attr: { "aria-label": `${slot.label} (${i + 1})` },
      });
      btn.style.setProperty("--tx", `${x.toFixed(1)}px`);
      btn.style.setProperty("--ty", `${y.toFixed(1)}px`);
      btn.style.setProperty("--push-x", `${(Math.cos(rad) * 14).toFixed(1)}px`);
      btn.style.setProperty("--push-y", `${(Math.sin(rad) * 14).toFixed(1)}px`);

      const iconWrap = btn.createDiv({ cls: "isketch-wheel-slot-icon" });
      setIcon(iconWrap, TOOL_ICONS[slot.kind]);
      btn.createDiv({ cls: "isketch-wheel-slot-swatch" });

      btn.addEventListener("click", () => this.selectToolByIndex(i));
      this.slotButtons.push(btn);
    });
  }

  private refreshWheelState(): void {
    const active = this.slots[this.activeIndex];
    this.slotButtons.forEach((btn, i) => {
      const slot = this.slots[i];
      btn.toggleClass("is-selected", i === this.activeIndex);
      const swatch = btn.querySelector(".isketch-wheel-slot-swatch") as HTMLElement | null;
      if (swatch) {
        swatch.style.backgroundColor = slot.color;
      }
    });

    this.centerDotEl.style.backgroundColor = active.color;
    const dotSize = Math.min(28, Math.max(8, active.width * 1.4));
    this.centerDotEl.style.width = `${dotSize}px`;
    this.centerDotEl.style.height = `${dotSize}px`;
    this.centerDotEl.style.opacity = String(Math.max(0.35, active.opacity));
  }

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

    if (slot.kind === "lasso") {
      this.inspectorEl.createDiv({
        cls: "isketch-inspector-hint",
        text: "囲んで選択 → 枠内ドラッグで移動、下のバーで色・太さ・削除を変更できます。",
      });
      return;
    }

    // Width slider
    this.createSlider(
      `太さ`,
      `${slot.width.toFixed(1)}`,
      slot.kind === "marker" || slot.kind === "eraser" ? 4 : 0.8,
      slot.kind === "marker" || slot.kind === "eraser" ? 48 : 24,
      0.4,
      slot.width,
      (val, labelEl) => {
        slot.width = val;
        labelEl.setText(`太さ: ${slot.width.toFixed(1)}`);
        this.refreshWheelState();
        this.callbacks.onToolUpdated(slot);
      }
    );

    if (slot.kind === "eraser") {
      this.inspectorEl.createDiv({
        cls: "isketch-inspector-hint",
        text: "なぞった部分だけを綺麗に切り抜きます（部分消しゴム）。",
      });
      return;
    }

    // Opacity slider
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
        this.callbacks.onToolUpdated(slot);
      }
    );

    // Smoothing slider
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
        this.callbacks.onToolUpdated(slot);
      }
    );

    // Pressure sensitivity slider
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
        this.callbacks.onToolUpdated(slot);
      }
    );

    // COPIC-inspired color grid
    const grid = this.inspectorEl.createDiv({ cls: "isketch-color-grid" });
    for (const item of COPIC_PALETTE) {
      const sw = grid.createEl("button", {
        cls: "isketch-color-swatch",
        attr: { "aria-label": item.name, title: item.name },
      });
      sw.style.backgroundColor = item.hex;
      sw.toggleClass("is-active", slot.color.toLowerCase() === item.hex.toLowerCase());
      sw.addEventListener("click", () => {
        slot.color = item.hex;
        this.refreshWheelState();
        this.rebuildInspectorBody();
        this.callbacks.onToolUpdated(slot);
      });
    }

    // Custom color picker
    const customRow = this.inspectorEl.createDiv({ cls: "isketch-custom-color-row" });
    customRow.createSpan({ text: "カスタム色" });
    const picker = customRow.createEl("input", {
      type: "color",
      attr: { value: slot.color },
    });
    picker.addEventListener("input", () => {
      slot.color = picker.value;
      this.refreshWheelState();
      this.callbacks.onToolUpdated(slot);
    });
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

  private buildSelectionBar(): void {
    this.selectionBarEl = this.container.createDiv({
      cls: "isketch-selection-bar is-hidden",
    });
    blockSidebarSwipe(this.selectionBarEl);

    this.selectionCountEl = this.selectionBarEl.createSpan({
      cls: "isketch-selection-count",
      text: "0 本選択",
    });

    const quickColors = ["#1e1f22", "#1d4e89", "#2f7d4c", "#dc2626", "#ea580c", "#eab308", "#7c3aed"];
    const colorRow = this.selectionBarEl.createDiv({ cls: "isketch-selection-colors" });
    for (const hex of quickColors) {
      const btn = colorRow.createEl("button", {
        cls: "isketch-mini-swatch",
        attr: { "aria-label": `色を ${hex} に変更` },
      });
      btn.style.backgroundColor = hex;
      btn.addEventListener("click", () => this.callbacks.onSelectionColor(hex));
    }

    const thinBtn = this.selectionBarEl.createEl("button", {
      cls: "isketch-icon-btn",
      attr: { "aria-label": "線を細くする" },
    });
    setIcon(thinBtn, "minus");
    thinBtn.addEventListener("click", () => this.callbacks.onSelectionWidthScale(0.8));

    const thickBtn = this.selectionBarEl.createEl("button", {
      cls: "isketch-icon-btn",
      attr: { "aria-label": "線を太くする" },
    });
    setIcon(thickBtn, "plus");
    thickBtn.addEventListener("click", () => this.callbacks.onSelectionWidthScale(1.25));

    const dupBtn = this.selectionBarEl.createEl("button", {
      cls: "isketch-icon-btn",
      attr: { "aria-label": "複製" },
    });
    setIcon(dupBtn, "copy");
    dupBtn.addEventListener("click", () => this.callbacks.onSelectionDuplicate());

    const delBtn = this.selectionBarEl.createEl("button", {
      cls: "isketch-icon-btn isketch-btn-danger",
      attr: { "aria-label": "削除 (Delete)" },
    });
    setIcon(delBtn, "trash-2");
    delBtn.addEventListener("click", () => this.callbacks.onSelectionDelete());

    const clearBtn = this.selectionBarEl.createEl("button", {
      cls: "isketch-icon-btn",
      attr: { "aria-label": "選択解除 (Esc)" },
    });
    setIcon(clearBtn, "x");
    clearBtn.addEventListener("click", () => this.callbacks.onSelectionClear());
  }
}
