// The tab library view: toolbar, four views, actions, live reload, drop to open.

import { debounce, FuzzySuggestModal, ItemView, Menu, Notice, setIcon, TFile, ViewStateResult, WorkspaceLeaf } from "obsidian";
import { Library, parse, Tab } from "./core/library";
import { acceptFlag, dismissFlag, move, stats } from "./core/sort";
import { compare, fileSide } from "./compare";
import { exportLibrary, openFile, openText, updateLibrary } from "./files";
import type SideberyTabsPlugin from "./main";
import { browserGrid, folderGrid } from "./render/grid";
import { Model, matcher } from "./render/model";
import { Ctx } from "./render/parts";
import { browserTree, folderTree } from "./render/tree";
import type { GroupMode, ViewMode } from "./settings";

export const VIEW_TYPE = "sidebery-tabs-view";

interface State {
	file?: string;
	mode?: ViewMode;
	group?: GroupMode;
	flagged?: boolean;
}

export class TabsView extends ItemView {
	file: TFile | null = null;
	private text = "";
	private lib: Library | null = null;
	private error = "";
	private mode: ViewMode;
	private group: GroupMode;
	private query = "";
	private flaggedOnly = false;
	/** Open/closed per node key, set by clicks. Kept across reloads. */
	private open = new Map<string, boolean>();
	private all: "expand" | "collapse" | null = null;

	private headEl!: HTMLElement;
	private bodyEl!: HTMLElement;
	/** Update the toolbar's active states. */
	private syncers: (() => void)[] = [];

	constructor(leaf: WorkspaceLeaf, private plugin: SideberyTabsPlugin) {
		super(leaf);
		this.mode = plugin.settings.defaultView;
		this.group = plugin.settings.defaultGroup;
	}

	getViewType(): string {
		return VIEW_TYPE;
	}

	getDisplayText(): string {
		return this.file ? this.file.basename.replace(/\.tabs$/, "") : "Sidebery tabs";
	}

	getIcon(): string {
		return "layout-list";
	}

	getState(): Record<string, unknown> {
		return { file: this.file?.path, mode: this.mode, group: this.group, flagged: this.flaggedOnly };
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const s = (state ?? {}) as State;
		if (s.mode) this.mode = s.mode;
		if (s.group) this.group = s.group === "browser" ? "browser" : "folder";
		if (typeof s.flagged === "boolean") this.flaggedOnly = s.flagged;
		if (s.file && s.file !== this.file?.path) {
			const f = this.app.vault.getAbstractFileByPath(s.file);
			if (f instanceof TFile) await this.openLibrary(f);
			else this.showError(`File not found: ${s.file}`);
		} else this.render();
		await super.setState(state, result);
	}

	async onOpen(): Promise<void> {
		const root = this.contentEl;
		root.empty();
		root.addClass("sbt-view");
		this.toolbar(root.createDiv({ cls: "sbt-toolbar" }));
		this.headEl = root.createDiv({ cls: "sbt-head" });
		this.bodyEl = root.createDiv({ cls: "sbt-body" });

		this.registerEvent(this.app.vault.on("modify", f => {
			if (f === this.file) void this.reload();
		}));
		this.registerEvent(this.app.vault.on("rename", f => {
			if (f === this.file) this.render();
		}));
		this.registerEvent(this.app.vault.on("delete", f => {
			if (f === this.file) {
				this.file = null;
				this.lib = null;
				this.showError("The library file was deleted.");
			}
		}));

		root.addEventListener("dragover", e => {
			e.preventDefault();
			root.addClass("is-drag-over");
		});
		root.addEventListener("dragleave", e => {
			if (!root.contains(e.relatedTarget as Node)) root.removeClass("is-drag-over");
		});
		root.addEventListener("drop", e => {
			e.preventDefault();
			root.removeClass("is-drag-over");
			void this.onDrop(e);
		});
		this.render();
	}

	async onClose(): Promise<void> {
		this.contentEl.empty();
	}

	// ── Loading ───────────────────────────────────────────────────────────

	async openLibrary(file: TFile): Promise<void> {
		if (file !== this.file) {
			this.open.clear();
			this.all = null;
		}
		this.file = file;
		await this.reload();
		this.app.workspace.requestSaveLayout();
		// The tab title shows the file name.
		(this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
	}

	/** Reads the file again. Re-renders only if the text changed (keeps scroll and open state). */
	private async reload(force = false): Promise<void> {
		if (!this.file) return;
		const text = await this.app.vault.read(this.file);
		if (!force && text === this.text && this.lib) return;
		this.setText(text);
		this.render();
	}

	private setText(text: string): void {
		this.text = text;
		try {
			this.lib = parse(text);
			this.error = "";
		} catch (e) {
			this.lib = null;
			this.error = `Cannot read ${this.file?.path}: ${(e as Error).message}`;
		}
	}

	private async onDrop(e: DragEvent): Promise<void> {
		const folder = this.plugin.settings.importFolder;
		try {
			const osFile = e.dataTransfer?.files?.[0];
			// Files dragged from the vault's file explorer.
			const drag = (this.app as unknown as { dragManager?: { draggable?: { file?: unknown } } }).dragManager?.draggable;
			const vaultFile = drag?.file instanceof TFile ? drag.file : null;
			let res;
			if (vaultFile) res = await openFile(this.app, vaultFile);
			else if (osFile) res = await openText(this.app, await osFile.text(), osFile.name, folder);
			else {
				const p = e.dataTransfer?.getData("text/plain")?.trim();
				const f = p ? this.app.vault.getAbstractFileByPath(p) : null;
				if (!(f instanceof TFile)) return void new Notice("Drop a Sidebery snapshot or a .tabs.json file.");
				res = await openFile(this.app, f);
			}
			if (res.kind === "error") return void new Notice(res.message);
			await this.openLibrary(res.file);
		} catch (err) {
			new Notice(`Could not open the file: ${(err as Error).message}`);
		}
	}

	// ── Actions (they read the file again before they write) ──────────────

	private async change(what: string, fn: (lib: Library) => void): Promise<void> {
		if (!this.file) return;
		try {
			const text = await updateLibrary(this.app, this.file, fn);
			this.setText(text);
			this.render();
		} catch (e) {
			new Notice(`${what}: ${(e as Error).message}`);
		}
	}

	private menu(e: MouseEvent, t: Tab): void {
		const m = new Menu();
		const lib = this.lib;
		if (!lib) return;
		const model = new Model(lib);
		const place = model.tree.place(t);
		const isFolder = model.isGroup(t);
		if (!t.url.startsWith("about:") && !t.url.startsWith("moz-extension:")) {
			m.addItem(i => i.setTitle("Open in browser").setIcon("external-link").onClick(() => window.open(t.url, "_blank")));
		}
		m.addItem(i => i.setTitle("Copy URL").setIcon("copy").onClick(() => void navigator.clipboard.writeText(t.url)));
		m.addSeparator();
		if (t.flag) {
			const to = model.path(t.flag.to);
			m.addItem(i => i.setTitle(`Accept flag: move to ${to} (${t.flag?.p}%)`).setIcon("check").onClick(() => this.change("Accept", l => acceptFlag(l, t.id))));
			m.addItem(i => i.setTitle("Dismiss flag: keep here").setIcon("x").onClick(() => this.change("Dismiss", l => dismissFlag(l, t.id))));
		}
		if (!isFolder) {
			const kids = model.tree.descendants(t.id).length;
			m.addItem(i => i.setTitle(kids ? `Move to folder (with ${kids} tabs under it)…` : "Move to folder…").setIcon("folder-input").onClick(() => this.pickFolder(t)));
			if (place) m.addItem(i => i.setTitle("Move to the top level").setIcon("inbox").onClick(() => this.change("Move", l => move(l, t.id, ""))));
			if (!t.flag && !t.confirmed && place) {
				m.addItem(i => i.setTitle("Confirm this folder").setIcon("check-check").onClick(() => this.change("Confirm", l => dismissFlag(l, t.id))));
			}
		}
		m.showAtMouseEvent(e);
	}

	private pickFolder(t: Tab): void {
		const lib = this.lib;
		if (!lib) return;
		new FolderModal(this, new Model(lib), path => void this.change("Move", l => move(l, t.id, path))).open();
	}

	private async export(): Promise<void> {
		if (!this.file || !this.lib) return;
		try {
			const path = await exportLibrary(this.app, this.file, this.lib);
			new Notice(`Exported: ${path}`);
		} catch (e) {
			new Notice(`Export failed: ${(e as Error).message}`);
		}
	}

	// ── Toolbar ───────────────────────────────────────────────────────────

	private toolbar(bar: HTMLElement): void {
		const seg = (opts: [string, string, string][], get: () => string, set: (v: string) => void) => {
			const box = bar.createDiv({ cls: "sbt-seg" });
			for (const [value, label, icon] of opts) {
				const b = box.createEl("button", { cls: "sbt-btn", attr: { "aria-label": label } });
				setIcon(b.createSpan(), icon);
				b.createSpan({ text: label });
				b.addEventListener("click", () => {
					set(value);
					this.app.workspace.requestSaveLayout();
					this.render();
				});
				this.syncers.push(() => b.toggleClass("is-active", get() === value));
			}
		};
		seg([["tree", "Tree", "list-tree"], ["grid", "Grid", "layout-grid"]], () => this.mode, v => (this.mode = v as ViewMode));
		seg([["browser", "Browser", "app-window"], ["folder", "Folders", "folder-tree"]], () => this.group, v => (this.group = v as GroupMode));

		const search = bar.createEl("input", { cls: "sbt-search", attr: { type: "search", placeholder: "Search titles, URLs, folders" } });
		const onSearch = debounce(() => {
			this.query = search.value;
			this.render();
		}, 150, true);
		search.addEventListener("input", onSearch);

		const flagged = bar.createEl("button", { cls: "sbt-btn", attr: { "aria-label": "Show only flagged tabs" } });
		setIcon(flagged.createSpan(), "flag");
		flagged.createSpan({ text: "Flagged" });
		flagged.addEventListener("click", () => {
			this.flaggedOnly = !this.flaggedOnly;
			this.app.workspace.requestSaveLayout();
			this.render();
		});
		this.syncers.push(() => flagged.toggleClass("is-active", this.flaggedOnly));

		const icon = (name: string, label: string, fn: (e: MouseEvent) => void) => {
			const b = bar.createEl("button", { cls: "sbt-btn sbt-icon", attr: { "aria-label": label } });
			setIcon(b, name);
			b.addEventListener("click", fn);
			return b;
		};
		icon("chevrons-up-down", "Expand all", () => {
			this.open.clear();
			this.all = "expand";
			this.render();
		});
		icon("chevrons-down-up", "Collapse all", () => {
			this.open.clear();
			this.all = "collapse";
			this.render();
		});
		icon("more-horizontal", "More", e => {
			const m = new Menu();
			m.addItem(i => i.setTitle("Open library…").setIcon("folder-open").onClick(() => this.plugin.pickLibrary(this.leaf)));
			m.addItem(i => i.setTitle("Reload").setIcon("refresh-cw").onClick(() => void this.reload(true)));
			m.addSeparator();
			m.addItem(i => i.setTitle("Export Sidebery snapshot").setIcon("download").onClick(() => void this.export()));
			const file = this.file;
			if (file) m.addItem(i => i.setTitle("Compare with another snapshot…").setIcon("git-compare").onClick(() => void compare(this.plugin, fileSide(this.app, file))));
			m.showAtMouseEvent(e);
		});
	}

	// ── Render ────────────────────────────────────────────────────────────

	private showError(msg: string): void {
		this.error = msg;
		this.render();
	}

	render(): void {
		if (!this.bodyEl) return;
		this.syncers.forEach(s => s());
		const scroll = this.bodyEl.scrollTop;
		this.headEl.empty();
		this.bodyEl.empty();

		if (!this.lib) {
			const z = this.bodyEl.createDiv({ cls: "sbt-empty" });
			setIcon(z.createDiv({ cls: "sbt-empty-icon" }), "layout-list");
			if (this.error) z.createDiv({ cls: "sbt-error", text: this.error });
			z.createDiv({ text: "Drop a Sidebery snapshot or a .tabs.json file here." });
			z.createDiv({ cls: "sbt-hint", text: "A snapshot is saved as a tab library next to it (name.tabs.json). The snapshot is not changed." });
			const b = z.createEl("button", { text: "Open a library…" });
			b.addEventListener("click", () => this.plugin.pickLibrary(this.leaf));
			return;
		}

		const model = new Model(this.lib);
		const ctx: Ctx = {
			model,
			settings: this.plugin.settings,
			group: this.group,
			match: matcher(model, this.query, this.flaggedOnly),
			isOpen: (key, byDefault) => this.open.get(key) ?? (this.all ? this.all === "expand" : byDefault),
			setOpen: (key, open) => this.open.set(key, open),
			menu: (e, t) => this.menu(e, t),
		};

		const st = stats(this.lib);
		const snapTime = (this.lib.source.snapshot as { time?: unknown }).time;
		this.headEl.createSpan({ cls: "sbt-file", text: this.file?.path ?? "" });
		if (typeof snapTime === "number") this.headEl.createSpan({ text: `snapshot ${new Date(snapTime).toLocaleString()}` });
		const facts = [`${st.tabs} tabs`, `${st.folders.length} folders`, `${st.top} at the top level`, `${st.flagged} flagged`, `${st.confirmed} confirmed`];
		if (model.dupes.size) facts.push(`${model.dupes.size} duplicate URLs`);
		this.headEl.createSpan({ text: facts.join(" · ") });

		const out = this.bodyEl.createDiv({ cls: this.mode === "grid" ? "sbt-grid-view" : "sbt-tree" });
		const shown =
			this.mode === "tree"
					? this.group === "browser" ? browserTree(out, ctx) : folderTree(out, ctx)
					: this.group === "browser" ? browserGrid(out, ctx) : folderGrid(out, ctx);
		if (ctx.match) {
			const n = this.headEl.createSpan({ cls: "sbt-matches", text: `${shown} match${shown === 1 ? "" : "es"}` });
			if (!shown) n.addClass("is-none");
		}
		this.bodyEl.scrollTop = scroll;
	}
}

class FolderModal extends FuzzySuggestModal<string> {
	constructor(view: TabsView, private model: Model, private done: (path: string) => void) {
		super(view.app);
		this.setPlaceholder("Move to folder");
	}

	getItems(): string[] {
		return ["", ...this.model.folders.map(f => f.path)];
	}

	getItemText(p: string): string {
		const d = this.model.desc(p);
		return `${this.model.path(p)}${p ? `  (${p})` : ""}${d ? " — " + d : ""}`;
	}

	onChooseItem(p: string): void {
		this.done(p);
	}
}

/** Opens a vault file in a Sidebery tabs view (importing a snapshot first). */
export async function openInView(plugin: SideberyTabsPlugin, file: TFile, leaf?: WorkspaceLeaf): Promise<void> {
	const res = await openFile(plugin.app, file);
	if (res.kind === "error") return void new Notice(res.message);
	const ws = plugin.app.workspace;
	const existing = ws.getLeavesOfType(VIEW_TYPE).find(l => (l.view as TabsView).file === res.file);
	const target = existing ?? leaf ?? ws.getLeaf("tab");
	await target.setViewState({ type: VIEW_TYPE, active: true, state: { file: res.file.path } });
	await ws.revealLeaf(target);
}
