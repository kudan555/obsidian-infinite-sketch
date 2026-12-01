import { MarkdownView, Notice, Plugin, TFile, TFolder, WorkspaceLeaf } from "obsidian";
import { InfiniteSketchSettingTab } from "./settings";
import { InfiniteSketchView, VIEW_TYPE_INFINITE_SKETCH } from "./sketchView";
import {
  createEmptyDocument,
  DEFAULT_PRESETS,
  DEFAULT_SETTINGS,
  DEFAULT_TOOL_SLOTS,
  InfiniteSketchSettings,
  serializeSketchFile,
} from "./types";

export default class InfiniteSketchPlugin extends Plugin {
  settings: InfiniteSketchSettings = { ...DEFAULT_SETTINGS };
  private convertingLeaves = new WeakSet<WorkspaceLeaf>();

  async onload(): Promise<void> {
    await this.loadSettings();

    this.registerView(
      VIEW_TYPE_INFINITE_SKETCH,
      (leaf) => new InfiniteSketchView(leaf, this)
    );

    // Keep backward compatibility with v0.1 .vecsketch files
    this.registerExtensions(["vecsketch"], VIEW_TYPE_INFINITE_SKETCH);

    // Auto-switch .vecsketch.md files opened in MarkdownView to InfiniteSketchView
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        if (leaf) void this.maybeSwitchToSketchView(leaf);
      })
    );
    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        this.app.workspace.iterateAllLeaves((leaf) => {
          void this.maybeSwitchToSketchView(leaf);
        });
      })
    );
    this.app.workspace.onLayoutReady(() => {
      this.app.workspace.iterateAllLeaves((leaf) => {
        void this.maybeSwitchToSketchView(leaf);
      });
    });

    // Ribbon icon to create a new infinite sketch
    this.addRibbonIcon("pen-tool", "新規 Infinite Sketch を作成", () => {
      void this.createNewSketch(this.settings.defaultFolder);
    });

    // Command palette commands
    this.addCommand({
      id: "create-new-infinite-sketch",
      name: "新規 Infinite Sketch を作成",
      callback: () => {
        void this.createNewSketch(this.settings.defaultFolder);
      },
    });

    this.addCommand({
      id: "create-new-infinite-sketch-here",
      name: "現在開いているフォルダに新規 Infinite Sketch を作成",
      callback: () => {
        const activeFile = this.app.workspace.getActiveFile();
        const folder = activeFile?.parent?.path ?? this.settings.defaultFolder;
        void this.createNewSketch(folder);
      },
    });

    // Context menu on folders in File Explorer
    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (file instanceof TFolder) {
          menu.addItem((item) => {
            item
              .setTitle("新規 Infinite Sketch を作成")
              .setIcon("pen-tool")
              .onClick(() => {
                void this.createNewSketch(file.path);
              });
          });
        }
      })
    );

    this.addSettingTab(new InfiniteSketchSettingTab(this.app, this));
  }

  private isSketchMarkdownFile(file: TFile | null): boolean {
    if (!file || file.extension !== "md") return false;
    if (file.path.toLowerCase().endsWith(".vecsketch.md")) return true;
    const cache = this.app.metadataCache.getFileCache(file);
    return cache?.frontmatter?.["infinite-sketch"] === true;
  }

  private async maybeSwitchToSketchView(leaf: WorkspaceLeaf): Promise<void> {
    if (this.convertingLeaves.has(leaf)) return;
    if (!(leaf.view instanceof MarkdownView)) return;
    const file = leaf.view.file;
    if (!this.isSketchMarkdownFile(file) || !file) return;

    this.convertingLeaves.add(leaf);
    try {
      await leaf.setViewState({
        type: VIEW_TYPE_INFINITE_SKETCH,
        state: { file: file.path },
        active: leaf === this.app.workspace.activeLeaf,
      });
    } finally {
      this.convertingLeaves.delete(leaf);
    }
  }

  async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) ?? {};
    this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded);
    this.syncWheelSlots();

    if (!Array.isArray(this.settings.presets) || this.settings.presets.length === 0) {
      this.settings.presets = DEFAULT_PRESETS.map((p) => ({ ...p }));
    }
  }

  syncWheelSlots(): void {
    const desiredCount = Math.min(8, Math.max(4, this.settings.wheelSlotCount || 5));
    this.settings.wheelSlotCount = desiredCount;

    let slots = Array.isArray(this.settings.toolSlots)
      ? this.settings.toolSlots.filter((s) => s.kind !== "lasso")
      : [];

    if (slots.length < 4) {
      slots = DEFAULT_TOOL_SLOTS.map((s) => ({ ...s }));
    }

    while (slots.length < desiredCount) {
      const idx = slots.length + 1;
      slots.push({
        id: `slot-extra-${idx}`,
        kind: "pen",
        label: `ペン ${idx}`,
        icon: "pen-line",
        color: "#1d4e89",
        width: 2.6,
        opacity: 1.0,
        smoothing: 0.18,
        pressureSensitivity: 0.0,
      });
    }
    if (slots.length > desiredCount) {
      slots = slots.slice(0, desiredCount);
    }
    this.settings.toolSlots = slots;
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  async createNewSketch(folderPath: string): Promise<void> {
    const cleanFolder = folderPath.replace(/^\/+|\/+$/g, "");
    if (cleanFolder && !this.app.vault.getAbstractFileByPath(cleanFolder)) {
      await this.app.vault.createFolder(cleanFolder);
    }

    const now = new Date();
    const stamp = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, "0"),
      String(now.getDate()).padStart(2, "0"),
      "_",
      String(now.getHours()).padStart(2, "0"),
      String(now.getMinutes()).padStart(2, "0"),
      String(now.getSeconds()).padStart(2, "0"),
    ].join("");

    let filePath = cleanFolder
      ? `${cleanFolder}/Sketch_${stamp}.vecsketch.md`
      : `Sketch_${stamp}.vecsketch.md`;

    let counter = 1;
    while (this.app.vault.getAbstractFileByPath(filePath)) {
      filePath = cleanFolder
        ? `${cleanFolder}/Sketch_${stamp}_${counter}.vecsketch.md`
        : `Sketch_${stamp}_${counter}.vecsketch.md`;
      counter++;
    }

    const doc = createEmptyDocument(this.settings.defaultBackground);
    const created = await this.app.vault.create(
      filePath,
      serializeSketchFile(doc, true)
    );
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.setViewState({
      type: VIEW_TYPE_INFINITE_SKETCH,
      state: { file: created.path },
      active: true,
    });
    new Notice(`スケッチを作成しました: ${created.basename.replace(/\.vecsketch$/i, "")}`);
  }
}
