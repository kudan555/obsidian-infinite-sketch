import { Notice, TextFileView, WorkspaceLeaf } from "obsidian";
import { CanvasController } from "./canvasController";
import type InfiniteSketchPlugin from "./main";
import { exportDocumentToSVG } from "./renderer";
import { SketchOverlayUI } from "./toolWheel";
import {
  createEmptyDocument,
  DEFAULT_TOOL_SLOTS,
  VecSketchDocument,
} from "./types";

export const VIEW_TYPE_INFINITE_SKETCH = "infinite-sketch-view";

export class InfiniteSketchView extends TextFileView {
  private plugin: InfiniteSketchPlugin;
  private doc: VecSketchDocument;
  private controller: CanvasController | null = null;
  private ui: SketchOverlayUI | null = null;
  private saveTimer: number | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: InfiniteSketchPlugin) {
    super(leaf);
    this.plugin = plugin;
    this.doc = createEmptyDocument(plugin.settings.defaultBackground);
  }

  getViewType(): string {
    return VIEW_TYPE_INFINITE_SKETCH;
  }

  getDisplayText(): string {
    return this.file ? this.file.basename : "Infinite Sketch";
  }

  getIcon(): string {
    return "pen-tool";
  }

  getViewData(): string {
    const current = this.controller ? this.controller.getDocument() : this.doc;
    return JSON.stringify(current);
  }

  setViewData(data: string, _clear: boolean): void {
    try {
      const parsed = data.trim() ? JSON.parse(data) : null;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.strokes)) {
        this.doc = parsed as VecSketchDocument;
      } else {
        this.doc = createEmptyDocument(this.plugin.settings.defaultBackground);
      }
    } catch {
      this.doc = createEmptyDocument(this.plugin.settings.defaultBackground);
    }

    if (this.controller) {
      this.controller.setDocument(this.doc);
    }
  }

  clear(): void {
    this.doc = createEmptyDocument(this.plugin.settings.defaultBackground);
    if (this.controller) {
      this.controller.setDocument(this.doc);
    }
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass("isketch-view-content");

    const root = this.contentEl.createDiv({ cls: "isketch-root" });
    const canvas = root.createEl("canvas", { cls: "isketch-canvas" });

    this.ui = new SketchOverlayUI(
      root,
      DEFAULT_TOOL_SLOTS,
      this.plugin.settings.wheelSide,
      this.plugin.settings.palmRejection,
      {
        onSelectTool: (slot) => this.controller?.setActiveTool(slot),
        onToolUpdated: (slot) => this.controller?.setActiveTool(slot),
        onUndo: () => this.controller?.undo(),
        onRedo: () => this.controller?.redo(),
        onTogglePalmRejection: () => {
          if (!this.controller) return this.plugin.settings.palmRejection;
          const next = !this.controller.getPalmRejection();
          this.controller.setPalmRejection(next);
          return next;
        },
        onCycleBackground: () => {
          return this.controller?.cycleBackground() ?? this.doc.background;
        },
        onFitView: () => this.controller?.fitToContent(),
        onResetRotation: () => this.controller?.resetRotation(),
        onExportSVG: () => void this.exportSVG(),
        onSelectionColor: (c) => this.controller?.updateSelectedColor(c),
        onSelectionWidthScale: (f) => this.controller?.scaleSelectedWidth(f),
        onSelectionDuplicate: () => this.controller?.duplicateSelected(),
        onSelectionDelete: () => this.controller?.deleteSelected(),
        onSelectionClear: () => this.controller?.clearSelection(),
      }
    );

    this.controller = new CanvasController(
      canvas,
      this.doc,
      this.ui.getActiveSlot(),
      this.plugin.settings,
      {
        onDocumentChanged: () => this.scheduleSave(),
        onSelectionChanged: (count) => this.ui?.updateSelectionCount(count),
        onViewportChanged: (vp) => this.ui?.updateViewportState(vp),
        onHistoryChanged: (canUndo, canRedo) =>
          this.ui?.updateHistoryState(canUndo, canRedo),
        onToolIndexShortcut: (idx) => this.ui?.selectToolByIndex(idx),
        onShowToast: (msg) => this.ui?.showToast(msg),
      }
    );

    this.ui.updateViewportState(this.doc.viewport);
  }

  async onClose(): Promise<void> {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
      await this.save();
    }
    this.controller?.destroy();
    this.controller = null;
    this.ui = null;
  }

  private scheduleSave(): void {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
    }
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      this.requestSave();
    }, 600);
  }

  private async exportSVG(): Promise<void> {
    if (!this.file || !this.controller) return;
    const svg = exportDocumentToSVG(this.controller.getDocument());
    const folder = this.file.parent?.path ?? "";
    const base = this.file.basename;
    const outPath = folder ? `${folder}/${base}.svg` : `${base}.svg`;

    const existing = this.app.vault.getAbstractFileByPath(outPath);
    if (existing) {
      await this.app.vault.adapter.write(outPath, svg);
    } else {
      await this.app.vault.create(outPath, svg);
    }
    new Notice(`SVG を書き出しました: ${outPath}`);
  }
}
