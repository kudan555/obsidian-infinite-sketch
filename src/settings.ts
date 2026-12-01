import { App, PluginSettingTab, Setting } from "obsidian";
import type InfiniteSketchPlugin from "./main";
import { BackgroundStyle } from "./types";

export class InfiniteSketchSettingTab extends PluginSettingTab {
  plugin: InfiniteSketchPlugin;

  constructor(app: App, plugin: InfiniteSketchPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("デフォルト保存フォルダ")
      .setDesc("新規スケッチを作成するときの保存先フォルダ（空欄なら Vault ルート）")
      .addText((text) =>
        text
          .setPlaceholder("例: Inbox/Sketch")
          .setValue(this.plugin.settings.defaultFolder)
          .onChange(async (value) => {
            this.plugin.settings.defaultFolder = value.trim().replace(/^\/+|\/+$/g, "");
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("デフォルト背景スタイル")
      .setDesc("新規キャンバス作成時の背景")
      .addDropdown((dd) =>
        dd
          .addOption("paper", "紙 (Paper)")
          .addOption("grid", "方眼グリッド (Grid)")
          .addOption("dot", "ドット (Dot)")
          .addOption("dark", "ダーク (Dark)")
          .addOption("dark-grid", "ダーク方眼 (Dark Grid)")
          .setValue(this.plugin.settings.defaultBackground)
          .onChange(async (value) => {
            this.plugin.settings.defaultBackground = value as BackgroundStyle;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("パームリジェクション（ペン優先）")
      .setDesc("ON のとき指タッチはキャンバスの移動・ズーム専用になり、スタイラスのみで描画します")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.palmRejection)
          .onChange(async (value) => {
            this.plugin.settings.palmRejection = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("ツールホイールの配置")
      .setDesc("利き手に合わせてツールホイールを左または右に配置します（次回開いたときに反映）")
      .addDropdown((dd) =>
        dd
          .addOption("left", "左（右利きおすすめ）")
          .addOption("right", "右（左利きおすすめ）")
          .setValue(this.plugin.settings.wheelSide)
          .onChange(async (value) => {
            this.plugin.settings.wheelSide = value as "left" | "right";
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("ツールホイールのスロット数")
      .setDesc("ホイールに並べるツールの個数（4〜8個）。ホイールは上下ドラッグでくるくる回せます（次回開いたときに反映）")
      .addSlider((slider) =>
        slider
          .setLimits(4, 8, 1)
          .setValue(this.plugin.settings.wheelSlotCount)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.wheelSlotCount = value;
            this.plugin.syncWheelSlots();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("2本指タップ Undo / 3本指タップ Redo")
      .setDesc("Android などのタッチ操作で 2本指タップで元に戻す、3本指タップでやり直します")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.twoFingerUndo)
          .onChange(async (value) => {
            this.plugin.settings.twoFingerUndo = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("回転の 0° スナップ")
      .setDesc("ピンチ回転時に水平（0°）付近で軽く吸着させます")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.rotationSnap)
          .onChange(async (value) => {
            this.plugin.settings.rotationSnap = value;
            await this.plugin.saveSettings();
          })
      );
  }
}
