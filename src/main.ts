import { Notice, Plugin, TFolder } from "obsidian";
import { InfiniteSketchSettingTab } from "./settings";
import { InfiniteSketchView, VIEW_TYPE_INFINITE_SKETCH } from "./sketchView";
import {
  createEmptyDocument,
  DEFAULT_SETTINGS,
  InfiniteSketchSettings,
} from "./types";

export default class InfiniteSketchPlugin extends Plugin {
  settings: InfiniteSketchSettings = { ...DEFAULT_SETTINGS };

  async onload(): Promise<void> {
    await this.loadSettings();

    this.registerView(
      VIEW_TYPE_INFINITE_SKETCH,
      (leaf) => new InfiniteSketchView(leaf, this)
    );

    this.registerExtensions(["vecsketch"], VIEW_TYPE_INFINITE_SKETCH);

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

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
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
      ? `${cleanFolder}/Sketch_${stamp}.vecsketch`
      : `Sketch_${stamp}.vecsketch`;

    let counter = 1;
    while (this.app.vault.getAbstractFileByPath(filePath)) {
      filePath = cleanFolder
        ? `${cleanFolder}/Sketch_${stamp}_${counter}.vecsketch`
        : `Sketch_${stamp}_${counter}.vecsketch`;
      counter++;
    }

    const doc = createEmptyDocument(this.settings.defaultBackground);
    const created = await this.app.vault.create(filePath, JSON.stringify(doc));
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.openFile(created);
    new Notice(`スケッチを作成しました: ${created.basename}`);
  }
}
