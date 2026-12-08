import { App, PluginSettingTab, Setting } from "obsidian";
import type SideberyTabsPlugin from "./main";

export type FaviconSource = "google" | "duckduckgo" | "off";
export type ViewMode = "tree" | "grid";
export type GroupMode = "browser" | "folder";

export interface Settings {
	favicons: FaviconSource;
	/** Container names (comma separated) whose tabs never send their host to the favicon service. */
	privateContainers: string;
	defaultView: ViewMode;
	defaultGroup: GroupMode;
	/** Vault folder for libraries made from snapshots dropped from outside the vault. "" = vault root. */
	importFolder: string;
}

export const DEFAULT_SETTINGS: Settings = {
	favicons: "google",
	privateContainers: "",
	defaultView: "tree",
	defaultGroup: "browser",
	importFolder: "",
};

export class SettingsTab extends PluginSettingTab {
	constructor(app: App, private plugin: SideberyTabsPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		const s = this.plugin.settings;
		const save = async () => {
			await this.plugin.saveSettings();
			this.plugin.refreshViews();
		};

		new Setting(containerEl)
			.setName("Favicons")
			.setDesc("Favicons come from a web service. Every host name of your tabs goes to that service. Tabs in private windows and file, about and extension pages are never sent.")
			.addDropdown(d => d
				.addOption("google", "Google")
				.addOption("duckduckgo", "DuckDuckGo")
				.addOption("off", "Off")
				.setValue(s.favicons)
				.onChange(async v => { s.favicons = v as FaviconSource; await save(); }));

		new Setting(containerEl)
			.setName("Containers without favicons")
			.setDesc("Firefox container names, separated by commas. Hosts of tabs in these containers are never sent.")
			.addText(t => t
				.setPlaceholder("Banking, Private")
				.setValue(s.privateContainers)
				.onChange(async v => { s.privateContainers = v; await save(); }));

		new Setting(containerEl)
			.setName("Default view")
			.addDropdown(d => d
				.addOption("tree", "Tree")
				.addOption("grid", "Grid")
				.setValue(s.defaultView)
				.onChange(async v => { s.defaultView = v as ViewMode; await save(); }));

		new Setting(containerEl)
			.setName("Default grouping")
			.addDropdown(d => d
				.addOption("browser", "Browser (windows and panels)")
				.addOption("folder", "Folders")
				.setValue(s.defaultGroup)
				.onChange(async v => { s.defaultGroup = v as GroupMode; await save(); }));

		new Setting(containerEl)
			.setName("Import folder")
			.setDesc("Where a snapshot dropped from outside the vault is saved as a library. Empty = vault root.")
			.addText(t => t
				.setPlaceholder("tabs")
				.setValue(s.importFolder)
				.onChange(async v => { s.importFolder = v.trim().replace(/^\/+|\/+$/g, ""); await save(); }));
	}
}
