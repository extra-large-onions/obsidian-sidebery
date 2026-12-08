// The tab library (*.tabs.json): a flat tab list in tree order. There are no categories:
// a tab's place is its path in the tree. Folders are group tabs (Sidebery group pages);
// the folder path of a tab is the chain of folders above it ("game-dev/code").
// Version 1 files (with "categories" and "cat") are converted when they are read.

import { isObj, SbSnapshot, SbTab } from "./sidebery";

export const FORMAT = "sidebery-tabs";
export const VERSION = 2;
/** A folder with more tabs than this directly in it gets a "split it" warning. */
export const BIG_FOLDER = 40;

export interface Flag {
	/** A folder path: "could go in this folder". */
	to: string;
	/** Confidence 0-100. */
	p: number;
	why?: string;
}

export interface Tab {
	id: number;
	title: string;
	url: string;
	win: number;
	grp: number;
	panel?: string;
	parent?: number;
	flag?: Flag;
	confirmed?: boolean;
	sb?: Record<string, unknown>;
	[key: string]: unknown;
}

export interface Source {
	file?: string;
	importedAt?: number;
	/** Number of groups in each window, so empty groups survive the round trip. */
	layout: number[];
	/** The Sidebery snapshot without "tabs", verbatim. */
	snapshot: Record<string, unknown>;
}

export interface Library {
	format: string;
	version: number;
	tabs: Tab[];
	source: Source;
	[key: string]: unknown;
}

// ── Paths ─────────────────────────────────────────────────────────────────

const SEGMENT = /^[a-z0-9][a-z0-9-]*$/;

/** "" (the top level) or segments of a-z, 0-9 and "-", joined by "/". */
export function isValidPath(p: string): boolean {
	return p === "" || p.split("/").every(s => SEGMENT.test(s));
}

/** Parent path; "" for a top-level folder. */
export function parentOf(path: string): string {
	const i = path.lastIndexOf("/");
	return i < 0 ? "" : path.slice(0, i);
}

export function inSubtree(path: string, scope: string): boolean {
	return scope === "" || path === scope || path.startsWith(scope + "/");
}

/** The child of `scope` on the way to `path`, or null if `path` is not below `scope`. */
export function levelChild(path: string, scope: string): string | null {
	if (path === scope) return null;
	if (scope === "") return path.split("/")[0] || null;
	if (!path.startsWith(scope + "/")) return null;
	return `${scope}/${path.slice(scope.length + 1).split("/")[0]}`;
}

export function slug(name: string): string {
	return name
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

// ── Folders and the tree ──────────────────────────────────────────────────

const GROUP_URL = /^moz-extension:\/\/([^/]+)\/sidebery\/group\.html/;
/** Used for new folders when the library has no group tab to copy the add-on id from. */
const DEFAULT_GROUP_HOST = "treetabs";

export function isGroupTab(url: string): boolean {
	return GROUP_URL.test(url);
}

export function isFolder(t: Tab): boolean {
	return isGroupTab(t.url);
}

export function groupUrl(lib: Library, title: string): string {
	const host = lib.tabs.map(t => GROUP_URL.exec(t.url)?.[1]).find(Boolean) ?? DEFAULT_GROUP_HOST;
	return `moz-extension://${host}/sidebery/group.html#${encodeURIComponent(title)}`;
}

/** Tree lookups for one library state. Build a new one after a change. */
export class TabTree {
	readonly byId = new Map<number, Tab>();
	readonly kids = new Map<number, number[]>();
	private places = new Map<number, string>();

	constructor(readonly lib: Library) {
		for (const t of lib.tabs) this.byId.set(t.id, t);
		for (const t of lib.tabs) {
			if (t.parent === undefined || !this.byId.has(t.parent)) continue;
			const list = this.kids.get(t.parent) ?? [];
			list.push(t.id);
			this.kids.set(t.parent, list);
		}
	}

	parent(t: Tab): Tab | undefined {
		return t.parent !== undefined ? this.byId.get(t.parent) : undefined;
	}

	hasParent(t: Tab): boolean {
		return !!this.parent(t);
	}

	hasKids(t: Tab): boolean {
		return (this.kids.get(t.id)?.length ?? 0) > 0;
	}

	kidTabs(t: Tab): Tab[] {
		return (this.kids.get(t.id) ?? []).map(k => this.byId.get(k)).filter((x): x is Tab => !!x);
	}

	descendants(id: number): Tab[] {
		const out: Tab[] = [];
		const seen = new Set<number>([id]);
		const walk = (i: number) => {
			for (const k of this.kids.get(i) ?? []) {
				if (seen.has(k)) continue;
				seen.add(k);
				const t = this.byId.get(k);
				if (t) out.push(t);
				walk(k);
			}
		};
		walk(id);
		return out;
	}

	/** The tabs above `t`, top first. */
	ancestors(t: Tab): Tab[] {
		const out: Tab[] = [];
		const seen = new Set<number>([t.id]);
		for (let p = this.parent(t); p && !seen.has(p.id); p = this.parent(p)) {
			seen.add(p.id);
			out.unshift(p);
		}
		return out;
	}

	/** The folder path of the folders above `t` ("" = in no folder). */
	place(t: Tab): string {
		let v = this.places.get(t.id);
		if (v === undefined) {
			v = this.ancestors(t).filter(isFolder).map(folderSegment).join("/");
			this.places.set(t.id, v);
		}
		return v;
	}

	/** The path of a folder tab itself. */
	folderPath(f: Tab): string {
		const p = this.place(f);
		return p ? `${p}/${folderSegment(f)}` : folderSegment(f);
	}

	/** Folder tabs by path (a path can have one folder in each window). */
	folders(): Map<string, Tab[]> {
		const out = new Map<string, Tab[]>();
		for (const t of this.lib.tabs) {
			if (!isFolder(t)) continue;
			const p = this.folderPath(t);
			out.set(p, [...(out.get(p) ?? []), t]);
		}
		return out;
	}

	/**
	 * A unit is what moves together: a tab with everything under it. A folder is not a
	 * unit; each tab directly in a folder (or at the top level) starts its own unit.
	 */
	isUnitRoot(t: Tab): boolean {
		if (isFolder(t)) return false;
		const p = this.parent(t);
		return !p || isFolder(p);
	}

	/** The unit's tabs: the root, then everything under it. */
	members(root: Tab): Tab[] {
		return [root, ...this.descendants(root.id)];
	}

	/** A unit with more than one tab. It needs more confidence to move. */
	isCareful(root: Tab): boolean {
		return this.hasKids(root);
	}
}

function folderSegment(f: Tab): string {
	return slug(f.title) || `folder-${f.id}`;
}

function nextId(lib: Library): number {
	return lib.tabs.reduce((m, t) => Math.max(m, t.id), -1) + 1;
}

/** Index in lib.tabs just after `t` and everything under it. */
function endOfSubtree(lib: Library, tree: TabTree, t: Tab): number {
	const ids = new Set([t.id, ...tree.descendants(t.id).map(d => d.id)]);
	let end = lib.tabs.indexOf(t);
	lib.tabs.forEach((x, i) => {
		if (ids.has(x.id)) end = Math.max(end, i);
	});
	return end + 1;
}

/** Index in lib.tabs after the last tab of window `win`, group `grp` (in window/group order). */
function endOfGroup(lib: Library, win: number, grp: number): number {
	let at = -1;
	lib.tabs.forEach((t, i) => {
		if (t.win < win || (t.win === win && t.grp <= grp)) at = i;
	});
	return at + 1;
}

export interface FolderMeta {
	title?: string;
	desc?: string;
}

/**
 * The folder with this path in window `win`, group `grp`. Missing folders on the way are
 * made (as group tabs at the end of their parent). A new folder copies the title and
 * description of a folder with the same path in another window, or uses `meta`.
 */
export function ensureFolder(lib: Library, win: number, grp: number, path: string, meta?: (path: string) => FolderMeta | undefined): Tab | null {
	if (!path) return null;
	if (!isValidPath(path)) throw new Error(`"${path}" is not a valid folder path (a-z, 0-9, "-", and "/").`);
	let parent: Tab | null = null;
	let cur = "";
	for (const seg of path.split("/")) {
		cur = cur ? `${cur}/${seg}` : seg;
		const tree = new TabTree(lib);
		const all = tree.folders().get(cur) ?? [];
		let f: Tab | undefined = all.find(x => x.win === win && x.grp === grp);
		if (!f) {
			const like = all[0];
			const m = meta?.(cur);
			const title = m?.title || like?.title || seg;
			const desc = m?.desc ?? (typeof like?.sb?.note === "string" ? like.sb.note : undefined);
			const made: Tab = { id: nextId(lib), title, url: groupUrl(lib, title), win, grp };
			const panel = parent?.panel ?? lib.tabs.find(t => t.win === win && t.grp === grp)?.panel;
			if (panel !== undefined) made.panel = panel;
			if (parent) made.parent = parent.id;
			if (desc) made.sb = { note: desc };
			const at = parent ? endOfSubtree(lib, tree, parent) : endOfGroup(lib, win, grp);
			lib.tabs.splice(at, 0, made);
			f = made;
		}
		parent = f;
	}
	return parent;
}

/**
 * Moves a tab and everything under it into `folder` (null = the top level), after the
 * folder's last tab. Moving to the top level puts it after its old top-level branch.
 */
export function moveUnder(lib: Library, id: number, folder: Tab | null): void {
	const tree = new TabTree(lib);
	const root = tree.byId.get(id);
	if (!root) throw new Error(`No tab with id ${id}.`);
	const ids = new Set([root.id, ...tree.descendants(root.id).map(t => t.id)]);
	if (folder && ids.has(folder.id)) throw new Error(`Cannot move tab ${id} into itself.`);
	if (folder ? root.parent === folder.id : root.parent === undefined) return;
	const top = tree.ancestors(root)[0];
	const block = lib.tabs.filter(t => ids.has(t.id));
	lib.tabs = lib.tabs.filter(t => !ids.has(t.id));
	const rest = new TabTree(lib);
	const anchor = folder ?? top;
	const at = anchor ? endOfSubtree(lib, rest, anchor) : lib.tabs.length;
	const win = folder ? folder.win : root.win;
	const grp = folder ? folder.grp : root.grp;
	for (const t of block) {
		t.win = win;
		t.grp = grp;
		if (folder?.panel !== undefined) t.panel = folder.panel;
	}
	if (folder) root.parent = folder.id;
	else delete root.parent;
	lib.tabs.splice(at, 0, ...block);
}

/** Removes a folder tab. What was in it goes one level up, in place. */
export function dissolve(lib: Library, id: number): void {
	const f = lib.tabs.find(t => t.id === id);
	if (!f) return;
	for (const t of lib.tabs) {
		if (t.parent !== id) continue;
		if (f.parent !== undefined) t.parent = f.parent;
		else delete t.parent;
	}
	lib.tabs = lib.tabs.filter(t => t.id !== id);
}

// ── Import ────────────────────────────────────────────────────────────────

export interface ImportOptions {
	file?: string;
	now?: number;
}

/** A Sidebery snapshot as a library. The tree, the panels and the group tabs are kept. */
export function fromSnapshot(snap: SbSnapshot, opts: ImportOptions = {}): Library {
	const { tabs: windows, ...rest } = snap;
	const lib: Library = {
		format: FORMAT,
		version: VERSION,
		tabs: [],
		source: {
			file: opts.file,
			importedAt: opts.now ?? Date.now(),
			layout: windows.map(w => w.length),
			snapshot: rest,
		},
	};
	if (lib.source.file === undefined) delete lib.source.file;

	let id = 0;
	windows.forEach((groups, win) => {
		groups.forEach((group, grp) => {
			const stack: { id: number; lvl: number }[] = [];
			for (const raw of group) {
				const { url, title, panelId, lvl, ...sb } = raw;
				const depth = typeof lvl === "number" && lvl > 0 ? lvl : 0;
				while (stack.length && (stack[stack.length - 1] as { lvl: number }).lvl >= depth) stack.pop();
				const tab: Tab = { id, title: String(title ?? ""), url: String(url ?? ""), win, grp };
				if (typeof panelId === "string") tab.panel = panelId;
				else if (panelId !== undefined) sb.panelId = panelId;
				if (lvl !== undefined && typeof lvl !== "number") sb.lvl = lvl;
				const top = stack[stack.length - 1];
				if (depth > 0 && top) tab.parent = top.id;
				if (Object.keys(sb).length) tab.sb = sb;
				lib.tabs.push(tab);
				stack.push({ id, lvl: depth });
				id++;
			}
		});
	});
	return lib;
}

// ── Version 1 (categories) → version 2 (folders) ──────────────────────────

interface V1Category {
	id: string;
	name?: string;
	desc?: string;
}

const isIndexV1 = (id: string) => id === "index" || id.endsWith("/index");

/**
 * Converts a version 1 library in place: each category becomes a folder (a group tab
 * named like the category), and each unit moves into the folder of its category.
 * Flags point to the new folder paths. "categories" and "cat" are removed.
 */
export function upgrade(lib: Library): string[] {
	if (lib.version !== 1) return [];
	const cats = (Array.isArray(lib.categories) ? lib.categories : []) as V1Category[];
	const byId = new Map(cats.map(c => [c.id, c]));
	const name = (id: string) => byId.get(id)?.name || id.slice(id.lastIndexOf("/") + 1);
	const paths = new Map<string, string>();
	const pathOf = (id: string): string => {
		let p = paths.get(id);
		if (p === undefined) {
			const parent = id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : "";
			const seg = slug(name(id)) || slug(id.slice(id.lastIndexOf("/") + 1)) || "folder";
			p = parent ? `${pathOf(parent)}/${seg}` : seg;
			paths.set(id, p);
		}
		return p;
	};
	const target = (cat: unknown): string => {
		if (typeof cat !== "string" || !cat || cat === "index") return "";
		return pathOf(isIndexV1(cat) ? cat.slice(0, cat.lastIndexOf("/")) : cat);
	};
	const meta = new Map<string, FolderMeta>();
	for (const c of cats) if (!isIndexV1(c.id)) meta.set(pathOf(c.id), { title: name(c.id), desc: c.desc });

	// Old units: a tab without a parent, or under a group tab (a group tab is a unit too).
	const old = new TabTree(lib);
	const moves: [number, string][] = [];
	for (const t of lib.tabs) {
		const p = old.parent(t);
		const unit = !p || isFolder(p);
		const to = target(t.cat);
		if (unit && to) moves.push([t.id, to]);
	}
	for (const t of lib.tabs) {
		if (t.flag) {
			const to = target(t.flag.to);
			if (to) t.flag.to = to;
			else delete t.flag;
		}
		if (!target(t.cat)) delete t.confirmed;
		delete t.cat;
		delete t.seeded;
	}
	delete lib.categories;
	lib.version = VERSION;
	for (const [id, to] of moves) {
		const t = lib.tabs.find(x => x.id === id) as Tab;
		const f = ensureFolder(lib, t.win, t.grp, to, p => meta.get(p));
		moveUnder(lib, id, f);
	}
	return [`Converted from version 1: ${meta.size} categories became folders; ${moves.length} unit(s) moved into them.`];
}

// ── Export ────────────────────────────────────────────────────────────────

/** Depth of each tab in Sidebery's tree, from the parent chain (same window and group only). */
export function depths(lib: Library): Map<number, number> {
	const out = new Map<number, number>();
	const pos = new Map<number, Tab>();
	for (const t of lib.tabs) {
		const p = t.parent !== undefined ? pos.get(t.parent) : undefined;
		const ok = p && p.win === t.win && p.grp === t.grp;
		out.set(t.id, ok ? (out.get(p.id) ?? 0) + 1 : 0);
		pos.set(t.id, t);
	}
	return out;
}

function sbTab(t: Tab, lvl: number): SbTab {
	const o: SbTab = { url: t.url, title: t.title };
	if (t.panel !== undefined) o.panelId = t.panel;
	if (lvl > 0) o.lvl = lvl;
	for (const [k, v] of Object.entries(t.sb ?? {})) if (!(k in o)) o[k] = v;
	return o;
}

/** The library as a Sidebery snapshot: same windows, panels, tree and order (with your folders). */
export function toSnapshot(lib: Library): SbSnapshot {
	const windows: SbTab[][][] = lib.source.layout.map(n => Array.from({ length: n }, () => []));
	const lvl = depths(lib);
	for (const t of lib.tabs) {
		while (windows.length <= t.win) windows.push([]);
		const groups = windows[t.win] as SbTab[][];
		while (groups.length <= t.grp) groups.push([]);
		(groups[t.grp] as SbTab[]).push(sbTab(t, lvl.get(t.id) ?? 0));
	}
	return { ...clone(lib.source.snapshot), tabs: windows } as SbSnapshot;
}

// ── Serialize ─────────────────────────────────────────────────────────────

const TAB_KEYS = ["id", "title", "url", "win", "grp", "panel", "parent", "flag", "confirmed", "sb"];
const LIB_KEYS = ["format", "version", "tabs", "source"];

/** One tab per line; `source` last. */
export function stringify(lib: Library): string {
	const out: string[] = ["{"];
	out.push(`\t"format": ${JSON.stringify(lib.format)},`);
	out.push(`\t"version": ${JSON.stringify(lib.version)},`);
	out.push(`\t"tabs": ${lines(lib.tabs.map(t => ordered(t, TAB_KEYS)))},`);
	for (const [k, v] of Object.entries(lib)) {
		if (!LIB_KEYS.includes(k) && v !== undefined) out.push(`\t${JSON.stringify(k)}: ${indent(JSON.stringify(v, null, "\t"))},`);
	}
	out.push(`\t"source": ${indent(JSON.stringify(lib.source, null, "\t"))}`);
	out.push("}");
	return out.join("\n") + "\n";
}

function lines(items: unknown[]): string {
	if (!items.length) return "[]";
	return "[\n" + items.map(i => "\t\t" + JSON.stringify(i)).join(",\n") + "\n\t]";
}

function indent(s: string): string {
	return s.replace(/\n/g, "\n\t");
}

function ordered<T extends Record<string, unknown>>(obj: T, keys: string[]): Record<string, unknown> {
	const o: Record<string, unknown> = {};
	for (const k of keys) if (obj[k] !== undefined) o[k] = obj[k];
	for (const [k, v] of Object.entries(obj)) if (!(k in o) && v !== undefined) o[k] = v;
	return o;
}

export function isLibrary(data: unknown): data is Library {
	return isObj(data) && data.format === FORMAT;
}

/** Parses a library file (a version 1 file is converted). Throws on a wrong format. */
export function parse(text: string): Library {
	const data: unknown = JSON.parse(text);
	if (!isLibrary(data)) throw new Error(`Not a tab library (expected "format": "${FORMAT}").`);
	if (typeof data.version !== "number" || data.version > VERSION || data.version < 1) {
		throw new Error(`Library version ${String(data.version)} is not supported (max ${VERSION}).`);
	}
	if (!Array.isArray(data.tabs) || !isObj(data.source)) throw new Error('A library needs "tabs" and "source".');
	if (data.version === 1) {
		validate(data, { fix: true });
		upgrade(data);
	}
	return data;
}

// ── Validate ──────────────────────────────────────────────────────────────

export interface Check {
	ok: boolean;
	errors: string[];
	warnings: string[];
	fixed: string[];
}

/** Checks the invariants. With fix, repairs what it can, in place. */
export function validate(lib: Library, opts: { fix?: boolean } = {}): Check {
	const fix = !!opts.fix;
	const errors: string[] = [];
	const warnings: string[] = [];
	const fixed: string[] = [];

	if (lib.format !== FORMAT) errors.push(`format is not "${FORMAT}".`);
	if (lib.version !== VERSION && lib.version !== 1) errors.push(`version is not ${VERSION}.`);
	if (lib.version === VERSION && (lib.categories !== undefined || lib.tabs.some(t => t.cat !== undefined))) {
		if (fix) {
			delete lib.categories;
			for (const t of lib.tabs) delete t.cat;
			fixed.push(`Removed old "categories" / "cat" fields.`);
		} else errors.push(`Version ${VERSION} has no categories; remove "categories" and "cat".`);
	}

	const ids = new Set<number>();
	const pos = new Map<number, Tab>();
	for (const [i, t] of lib.tabs.entries()) {
		const at = `tabs[${i}] (id ${String(t.id)})`;
		if (!Number.isInteger(t.id) || ids.has(t.id)) errors.push(`${at}: id is missing or not unique.`);
		ids.add(t.id);
		if (typeof t.title !== "string" || typeof t.url !== "string") errors.push(`${at}: title and url must be strings.`);
		if (!Number.isInteger(t.win) || t.win < 0 || !Number.isInteger(t.grp) || t.grp < 0) errors.push(`${at}: win and grp must be whole numbers >= 0.`);
		if (t.parent !== undefined) {
			const p = pos.get(t.parent);
			if (!p || p.win !== t.win || p.grp !== t.grp) {
				if (fix) {
					delete t.parent;
					fixed.push(`${at}: removed a parent that is not an earlier tab in the same window and group.`);
				} else errors.push(`${at}: parent ${t.parent} is not an earlier tab in the same window and group.`);
			}
		}
		pos.set(t.id, t);
	}
	if (lib.version === 1) return { ok: errors.length === 0, errors, warnings, fixed };

	const tree = new TabTree(lib);
	const folders = tree.folders();
	for (const [i, t] of lib.tabs.entries()) {
		if (t.flag === undefined) continue;
		const at = `tabs[${i}] (id ${String(t.id)})`;
		const f = t.flag;
		const bad = !isObj(f) || typeof f.to !== "string" || !f.to || !folders.has(f.to) || typeof f.p !== "number" || f.p < 0 || f.p > 100;
		const same = !bad && tree.place(t) === f.to;
		if (bad || same) {
			if (fix) {
				delete t.flag;
				fixed.push(`${at}: removed a ${bad ? "bad" : "pointless"} flag.`);
			} else errors.push(`${at}: flag ${bad ? "is not valid (to must be an existing folder path, p 0-100)" : "points to the folder the tab is in"}.`);
		}
	}

	const direct = new Map<string, number>();
	for (const t of lib.tabs) if (tree.isUnitRoot(t)) direct.set(tree.place(t), (direct.get(tree.place(t)) ?? 0) + 1);
	for (const [p, n] of direct) {
		if (n > BIG_FOLDER && p) warnings.push(`Folder "${p}" has ${n} tabs directly in it. Consider subfolders.`);
	}
	return { ok: errors.length === 0, errors, warnings, fixed };
}

// ── Helpers ───────────────────────────────────────────────────────────────

export function clone<T>(v: T): T {
	return JSON.parse(JSON.stringify(v)) as T;
}

export function host(url: string): string {
	try {
		const u = new URL(url);
		return u.hostname || u.protocol.replace(/:$/, "");
	} catch {
		return "";
	}
}
