import { Notice, TextFileView, WorkspaceLeaf } from "obsidian";
import { CanvasController } from "./canvasController";
import type InfiniteSketchPlugin from "./main";
import { exportDocumentToSVG } from "./renderer";
import { SketchOverlayUI } from "./toolWheel";
import {
  createEmptyDocument,
  DEFAULT_TOOL_SLOTS,
  parseSketchFile,
  serializeSketchFile,
  VecSketchDocument,
} from "./types";

export const VIEW_TYPE_INFINITE_SKETCH = "infinite-sketch-view";

export class InfiniteSketchView extends TextFileView {
  private plugin: InfiniteSketchPlugin;
  private doc: VecSketchDocument;
  private controller: CanvasController | null = null;
  private ui: SketchOverlayUI | null = null;
  private saveTimer: number | null = null;
  private boundPaste: ((e: ClipboardEvent) => void) | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: InfiniteSketchPlugin) {
    super(leaf);
    this.plugin = plugin;
    this.doc = createEmptyDocument(plugin.settings.defaultBackground);
  }

  getViewType(): string {
    return VIEW_TYPE_INFINITE_SKETCH;
  }

  getDisplayText(): string {
    if (!this.file) return "Infinite Sketch";
    return this.file.basename.replace(/\.vecsketch$/i, "");
  }

  getIcon(): string {
    return "pen-tool";
  }

  getViewData(): string {
    const current = this.controller ? this.controller.getDocument() : this.doc;
    const isMd = this.file?.extension === "md";
    return serializeSketchFile(current, isMd);
  }

  setViewData(data: string, _clear: boolean): void {
    this.doc = parseSketchFile(data, this.plugin.settings.defaultBackground);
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
      this.plugin.settings.toolSlots,
      this.plugin.settings.presets,
      this.plugin.settings.wheelSide,
      this.plugin.settings.palmRejection,
      {
        onSelectTool: (slot) => this.controller?.setActiveTool(slot),
        onToolUpdated: (slot, allSlots) => {
          this.controller?.setActiveTool(slot);
          this.plugin.settings.toolSlots = allSlots;
          void this.plugin.saveSettings();
        },
        onPresetsUpdated: (presets) => {
          this.plugin.settings.presets = presets;
          void this.plugin.saveSettings();
        },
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
        onAddTextAt: (text, x, y, width) => {
          this.controller?.addTextAt(text, x, y, width);
        },
        onEditText: (id, text) => {
          this.controller?.updateTextContent(id, text);
        },
        onSetEditingTextId: (id) => {
          this.controller?.setEditingTextId(id);
        },
        getTextScreenGeometry: (wx, wy, worldFontSize, worldWidth) => {
          const ctrl = this.controller;
          if (!ctrl) {
            return { sx: 80, sy: 100, pxFontSize: 18, pxWidth: 220, isDark: false };
          }
          const sp = ctrl.worldToScreenPos(wx, wy);
          const z = ctrl.getZoom();
          return {
            sx: sp.x,
            sy: sp.y,
            pxFontSize: worldFontSize * z,
            pxWidth: worldWidth ? worldWidth * z : 220,
            isDark: ctrl.isDarkBackground(),
          };
        },
        onPickImageFile: (file) => {
          void this.insertImageBlob(file, file.name);
        },
        onOpenLink: (link) => {
          if (link.type === "wikilink") {
            void this.app.workspace.openLinkText(link.target, this.file?.path ?? "", false);
          } else {
            window.open(link.target, "_blank");
          }
        },
        onSelectionColor: (c) => this.controller?.updateSelectedColor(c),
        onSelectionWidthScale: (f) => this.controller?.scaleSelectedWidth(f),
        onSelectionBringFront: () => this.controller?.bringSelectedToFront(),
        onSelectionSendBack: () => this.controller?.sendSelectedToBack(),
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
        onSelectionChanged: (count, selText) =>
          this.ui?.updateSelectionCount(count, selText),
        onViewportChanged: (vp) => this.ui?.updateViewportState(vp),
        onHistoryChanged: (canUndo, canRedo) =>
          this.ui?.updateHistoryState(canUndo, canRedo),
        onToolIndexShortcut: (idx) => this.ui?.selectToolByIndex(idx),
        onSelectModeShortcut: () => this.ui?.toggleSelectMode(),
        onRequestTextInput: (x, y, w) => this.ui?.openTextModalAt(x, y, w),
        onRequestEditText: (item) => this.ui?.openTextEditorForItem(item),
        onCanvasTapWhileEditingText: () => this.ui?.commitInlineTextIfOpen() ?? false,
        resolveImageUrl: (path) => this.app.vault.adapter.getResourcePath(path),
        onShowToast: (msg) => this.ui?.showToast(msg),
      }
    );

    this.boundPaste = (e: ClipboardEvent) => {
      if (this.app.workspace.activeLeaf !== this.leaf) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
        return;
      }
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.startsWith("image/")) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            void this.insertImageBlob(blob, "pasted.png");
            return;
          }
        }
      }
    };
    window.addEventListener("paste", this.boundPaste);

    this.ui.updateViewportState(this.doc.viewport);
  }

  async onClose(): Promise<void> {
    if (this.boundPaste) {
      window.removeEventListener("paste", this.boundPaste);
      this.boundPaste = null;
    }
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
      await this.save();
    }
    this.controller?.destroy();
    this.controller = null;
    this.ui = null;
  }

  private async insertImageBlob(blob: Blob, origName: string): Promise<void> {
    if (!this.controller) return;
    const extMatch = origName.match(/\.([a-zA-Z0-9]+)$/);
    const ext = extMatch ? extMatch[1].toLowerCase() : "png";
    const stamp = Date.now().toString(36);
    const filename = `sketch_img_${stamp}.${ext}`;
    const sourcePath = this.file?.path ?? "";

    const targetPath = await this.app.fileManager.getAvailablePathForAttachment(
      filename,
      sourcePath
    );
    const buf = await blob.arrayBuffer();
    await this.app.vault.createBinary(targetPath, buf);

    const imgUrl = this.app.vault.adapter.getResourcePath(targetPath);
    const dims = await new Promise<{ w: number; h: number }>((resolve) => {
      const im = new Image();
      im.onload = () => resolve({ w: im.naturalWidth || 400, h: im.naturalHeight || 300 });
      im.onerror = () => resolve({ w: 400, h: 300 });
      im.src = imgUrl;
    });

    this.ui?.enterSelectMode();
    this.controller.addImageAtCenter(targetPath, dims.w, dims.h);
    new Notice(`画像を貼り付けました: ${targetPath}`);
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
    const base = this.file.basename.replace(/\.vecsketch$/i, "");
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
