// What the views need from a library, computed once per render.

import { host, isFolder, Library, Tab, TabTree } from "../core/library";
import { folderList, FolderStat, panelNames } from "../core/sort";

export interface Container {
	name: string;
	color: string;
}

export interface Group {
	win: number;
	grp: number;
	panel: string;
	panelName: string;
	tabs: Tab[];
}

export class Model {
	readonly tree: TabTree;
	readonly panels: Map<string, string>;
	readonly containers = new Map<string, Container>();
	readonly privateWins = new Set<number>();
	/** URL -> number of tabs with it (only URLs that appear more than once). */
	readonly dupes = new Map<string, number>();
	/** Folder paths, depth first. */
	readonly folders: FolderStat[];
	readonly folderByPath = new Map<string, FolderStat>();
	/** Units directly in each folder path ("" = top level), in file order. */
	readonly direct = new Map<string, Tab[]>();
	readonly groups: Group[] = [];

	constructor(readonly lib: Library) {
		this.tree = new TabTree(lib);
		this.panels = panelNames(lib);
		this.folders = folderList(lib, this.tree);
		for (const f of this.folders) this.folderByPath.set(f.path, f);

		const conts = (lib.source.snapshot.containers ?? {}) as Record<string, { name?: unknown; color?: unknown }>;
		for (const [id, c] of Object.entries(conts)) {
			this.containers.set(id, { name: typeof c?.name === "string" ? c.name : id, color: typeof c?.color === "string" ? c.color : "toolbar" });
		}

		const urls = new Map<string, number>();
		const byGroup = new Map<string, Group>();
		for (const t of lib.tabs) {
			if (t.url === "about:privatebrowsing") this.privateWins.add(t.win);
			if (!isFolder(t)) urls.set(t.url, (urls.get(t.url) ?? 0) + 1);
			if (this.tree.isUnitRoot(t)) {
				const p = this.tree.place(t);
				this.direct.set(p, [...(this.direct.get(p) ?? []), t]);
			}
			const key = `${t.win}/${t.grp}`;
			let g = byGroup.get(key);
			if (!g) {
				const panel = t.panel ?? "";
				g = { win: t.win, grp: t.grp, panel, panelName: this.panels.get(panel) ?? (panel || "Tabs"), tabs: [] };
				byGroup.set(key, g);
				this.groups.push(g);
			}
			g.tabs.push(t);
		}
		for (const [u, n] of urls) if (n > 1) this.dupes.set(u, n);
		this.groups.sort((a, b) => a.win - b.win || a.grp - b.grp);
	}

	get windows(): number[] {
		return [...new Set(this.groups.map(g => g.win))];
	}

	/** "Game dev › Code" for a folder path; "Top level" for "". */
	path(p: string): string {
		if (!p) return "Top level";
		const parts: string[] = [];
		let cur = "";
		for (const seg of p.split("/")) {
			cur = cur ? `${cur}/${seg}` : seg;
			parts.push(this.folderByPath.get(cur)?.name ?? seg);
		}
		return parts.join(" › ");
	}

	desc(p: string): string {
		return this.folderByPath.get(p)?.desc ?? "";
	}

	/** The tabs above `t` as text: "Hacker News › Ask HN". */
	trail(t: Tab): string {
		return this.tree.ancestors(t).map(a => a.title).join(" › ");
	}

	kids(id: number): Tab[] {
		return (this.tree.kids.get(id) ?? []).map(k => this.tree.byId.get(k)).filter((t): t is Tab => !!t);
	}

	container(t: Tab): Container | undefined {
		const id = t.sb?.containerId;
		return typeof id === "string" ? this.containers.get(id) : undefined;
	}

	isGroup(t: Tab): boolean {
		return isFolder(t);
	}

	host(t: Tab): string {
		return host(t.url);
	}
}

/** Every word must match the title, URL or the path above the tab. Empty query = all. */
export function matcher(model: Model, query: string, flaggedOnly: boolean): ((t: Tab) => boolean) | null {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length && !flaggedOnly) return null;
	return t => {
		if (flaggedOnly && !t.flag) return false;
		if (!words.length) return true;
		const hay = `${t.title} ${t.url} ${model.tree.place(t)} ${model.trail(t)}`.toLowerCase();
		return words.every(w => hay.includes(w));
	};
}

/** Flag color: yellow at p = 50, red at p = 100. */
export function flagColor(p: number): string {
	const x = Math.min(100, Math.max(50, p));
	const hue = 55 - ((x - 50) / 50) * 55;
	return `hsl(${hue.toFixed(0)}, 90%, 50%)`;
}

/** Sidebery / Firefox container color names. */
export const CONTAINER_COLORS: Record<string, string> = {
	blue: "#37adff",
	turquoise: "#00c79a",
	green: "#51cd00",
	yellow: "#ffcb00",
	orange: "#ff9f00",
	red: "#ff613d",
	pink: "#ff4bda",
	purple: "#af51f5",
	toolbar: "#7c7c7d",
};
