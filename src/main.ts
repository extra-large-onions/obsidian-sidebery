import { FuzzySuggestModal, Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { isLibraryPath, libraryFiles, snapshotCandidates } from "./files";
import { pullFromBrowser, pushToBrowser } from "./browser";
import { compare, fileSide } from "./compare";
import { DEFAULT_SETTINGS, Settings, SettingsTab } from "./settings";
import { openInView, TabsView, VIEW_TYPE } from "./view";

export default class SideberyTabsPlugin extends Plugin {
	settings: Settings = { ...DEFAULT_SETTINGS };

	async onload(): Promise<void> {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
		// "category" grouping became "folder" (categories are folders now).
		if (this.settings.defaultGroup !== "browser") this.settings.defaultGroup = "folder";
		this.registerView(VIEW_TYPE, leaf => new TabsView(leaf, this));
		this.addSettingTab(new SettingsTab(this.app, this));

		this.addRibbonIcon("layout-list", "Open tab library", () => this.pickLibrary());

		this.addCommand({
			id: "open-library",
			name: "Open tab library",
			callback: () => this.pickLibrary(),
		});
		this.addCommand({
			id: "import-snapshot",
			name: "Import Sidebery snapshot",
			callback: () => this.pickSnapshot(),
		});
		this.addCommand({
			id: "open-empty-view",
			name: "Open empty viewer (drop a file on it)",
			callback: async () => {
				const leaf = this.app.workspace.getLeaf("tab");
				await leaf.setViewState({ type: VIEW_TYPE, active: true });
			},
		});

		this.addCommand({
			id: "compare-snapshots",
			name: "Compare two snapshots (libraries, Sidebery snapshots, browser)",
			callback: () => void compare(this),
		});

		// The live browser (Tree Tabs extension + bridge, desktop only)
		this.addCommand({
			id: "pull-from-browser",
			name: "Pull tabs from browser",
			callback: () => void this.pull(),
		});
		this.addCommand({
			id: "push-arrange",
			name: "Send library to browser and arrange open tabs",
			checkCallback: checking => this.withLibrary(checking, f => void this.push(f, true)),
		});
		this.addCommand({
			id: "push-fields",
			name: "Send library to browser (save as snapshot, copy fields to open tabs)",
			checkCallback: checking => this.withLibrary(checking, f => void this.push(f, false)),
		});

		this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
			if (!(file instanceof TFile) || file.extension !== "json") return;
			menu.addItem(i => i.setTitle("Open in Sidebery tabs").setIcon("layout-list").onClick(() => void openInView(this, file)));
			menu.addItem(i => i.setTitle("Compare tabs with…").setIcon("git-compare").onClick(() => void compare(this, fileSide(this.app, file))));
			if (isLibraryPath(file.path)) {
				menu.addItem(i => i.setTitle("Send to browser and arrange tabs").setIcon("send").onClick(() => void this.push(file, true)));
				menu.addItem(i => i.setTitle("Send to browser (snapshot only)").setIcon("send").onClick(() => void this.push(file, false)));
			}
		}));
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	refreshViews(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) (leaf.view as TabsView).render();
	}

	/** The library of the active viewer or the active file; else pick one. */
	private withLibrary(checking: boolean, run: (f: TFile) => void): boolean {
		const view = this.app.workspace.getActiveViewOfType(TabsView);
		const active = view?.file ?? this.app.workspace.getActiveFile();
		if (checking) return true;
		if (active && isLibraryPath(active.path)) run(active);
		else {
			const files = libraryFiles(this.app);
			if (!files.length) new Notice("No .tabs.json library in the vault.");
			else new FilePicker(this, files, "Send which library to the browser?", run).open();
		}
		return true;
	}

	async pull(): Promise<void> {
		const note = new Notice("Pulling tabs from the browser…", 0);
		try {
			const file = await pullFromBrowser(this.app, this.settings.importFolder);
			note.hide();
			new Notice(`Pulled the open tabs into ${file.path}`);
			await openInView(this, file);
		} catch (err) {
			note.hide();
			new Notice((err as Error).message, 8000);
		}
	}

	async push(file: TFile, arrange: boolean): Promise<void> {
		const note = new Notice("Sending to the browser…", 0);
		try {
			const r = await pushToBrowser(this.app, file, { arrange });
			note.hide();
			const a = r.arranged;
			new Notice(a
				? `Arranged ${a.matched} open tabs${a.missing ? `; ${a.missing} not open` : ""}${a.extra ? `; ${a.extra} other tabs left at the end` : ""}. Saved as snapshot ${r.info.id}.`
				: `Saved as snapshot ${r.info.id} (${r.info.tabs} tabs); fields copied to ${r.updated ?? 0} open tabs.`, 8000);
		} catch (err) {
			note.hide();
			new Notice((err as Error).message, 8000);
		}
	}

	pickLibrary(leaf?: WorkspaceLeaf): void {
		const files = libraryFiles(this.app);
		if (!files.length) {
			new Notice("No .tabs.json library in the vault. Import a Sidebery snapshot first.");
			return this.pickSnapshot(leaf);
		}
		new FilePicker(this, files, "Open tab library", f => void openInView(this, f, leaf)).open();
	}

	pickSnapshot(leaf?: WorkspaceLeaf): void {
		const files = snapshotCandidates(this.app);
		if (!files.length) return void new Notice("No JSON files in the vault. Drop a snapshot on an empty viewer instead.");
		new FilePicker(this, files, "Import Sidebery snapshot (JSON)", f => void openInView(this, f, leaf)).open();
	}
}

class FilePicker extends FuzzySuggestModal<TFile> {
	constructor(plugin: Plugin, private files: TFile[], placeholder: string, private done: (f: TFile) => void) {
		super(plugin.app);
		this.setPlaceholder(placeholder);
	}

	getItems(): TFile[] {
		return this.files;
	}

	getItemText(f: TFile): string {
		return f.path;
	}

	onChooseItem(f: TFile): void {
		this.done(f);
	}
}
