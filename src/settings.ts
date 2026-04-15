import { App, PluginSettingTab } from "obsidian";
import SideberyPlugin from "./main";

export class SampleSettingTab extends PluginSettingTab {
	plugin: SideberyPlugin;

	constructor(app: App, plugin: SideberyPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.createEl('p', { text: 'Sidebery Snapshot Viewer — no settings yet.' });
	}
}
