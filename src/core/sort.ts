// Sorting into folders: the agent gives decisions, apply() turns them into moves and flags.
// A sort is fresh: applyProposal() resets the scope, then apply() sorts every unit in it.
// apply() alone (no reset) is a re-check: it moves only tabs still at the scope's level,
// and flags the rest.

import { depths, ensureFolder, host, inSubtree, isFolder, levelChild, Library, moveUnder, slug, Tab, TabTree } from "./library";

export { TabTree };

export interface Decision {
	id: number;
	/** The folder path the agent thinks the tab belongs in (any level). The scope itself = not sure. */
	folder: string;
	/** Confidence 0-100. */
	p: number;
	why?: string;
}

export interface ApplyOptions {
	/** The folder to sort in: "" (the top level, default) or a folder path such as "game-dev". */
	scope?: string;
	/** Move a single tab at this confidence or more (default 80). */
	moveAt?: number;
	/** Move a tab with tabs under it (they move along) at this confidence or more (default 90). */
	treeMoveAt?: number;
	/** Flag at this confidence or more (default 50). */
	flagAt?: number;
}

export interface ApplyResult {
	ok: boolean;
	errors: string[];
	/** Tabs moved, including the tabs under them. */
	moved: number;
	flagged: number;
	/** Old flags removed because the agent now agrees or is not sure. */
	cleared: number;
	/** Units that stay at the scope's level without a flag. */
	left: number;
	skipped: { id: number; reason: string }[];
	/** Units at the scope's level that got no decision. Each one needs a decision. */
	missing: number[];
}

/** Folder paths that exist in the library. */
function knownFolders(tree: TabTree): Set<string> {
	return new Set(tree.folders().keys());
}

export function apply(lib: Library, decisions: Decision[], opts: ApplyOptions = {}): ApplyResult {
	const scope = opts.scope ?? "";
	const moveAt = opts.moveAt ?? 80;
	const treeMoveAt = opts.treeMoveAt ?? 90;
	const flagAt = opts.flagAt ?? 50;
	const res: ApplyResult = { ok: false, errors: [], moved: 0, flagged: 0, cleared: 0, left: 0, skipped: [], missing: [] };

	let tree = new TabTree(lib);
	const known = knownFolders(tree);

	// 1. Check everything first. Any error: write nothing.
	if (scope && !known.has(scope)) res.errors.push(`Scope "${scope}" is not a folder.`);
	const seen = new Set<number>();
	for (const [i, d] of decisions.entries()) {
		const at = `decision ${i + 1} (id ${String(d?.id)})`;
		if (!d || typeof d !== "object") { res.errors.push(`${at}: not an object.`); continue; }
		const t = tree.byId.get(d.id);
		if (!t) res.errors.push(`${at}: no tab with this id.`);
		else if (isFolder(t)) res.errors.push(`${at}: tab ${d.id} is a folder. Folders are not sorted; give decisions for the tabs in it.`);
		if (seen.has(d.id)) res.errors.push(`${at}: a second decision for the same tab.`);
		seen.add(d.id);
		if ("cat" in d && !("folder" in d)) res.errors.push(`${at}: "cat" is gone; use "folder" (a folder path).`);
		else if (typeof d.folder !== "string" || (d.folder !== "" && !known.has(d.folder))) res.errors.push(`${at}: unknown folder ${JSON.stringify(d.folder)}.`);
		if (typeof d.p !== "number" || !(d.p >= 0 && d.p <= 100)) res.errors.push(`${at}: p must be a number 0-100.`);
	}
	if (res.errors.length) return res;

	const placeOf = new Map(lib.tabs.map(t => [t.id, tree.place(t)]));
	const at = (t: Tab) => placeOf.get(t.id) ?? "";
	// Confirmed = you put it there. The agent skips it, except to sort it further down
	// (it sits directly in the scope being sorted).
	const locked = (t: Tab) => !!t.confirmed && !(scope !== "" && at(t) === scope);

	// 2. Moves: only units directly at the scope's level. The unit moves as one.
	const moved = new Set<number>();
	for (const d of decisions) {
		const t = tree.byId.get(d.id) as Tab;
		if (locked(t) || at(t) !== scope || !tree.isUnitRoot(t)) continue;
		const c = levelChild(d.folder, scope);
		if (!c) continue;
		if (d.p < (tree.isCareful(t) ? treeMoveAt : moveAt)) continue;
		const n = tree.members(t).length;
		const f = ensureFolder(lib, t.win, t.grp, c);
		moveUnder(lib, t.id, f);
		delete t.flag;
		moved.add(t.id);
		res.moved += n;
		tree = new TabTree(lib);
	}

	// 3. Flags and agreement for every other decision.
	for (const d of decisions) {
		const t = tree.byId.get(d.id) as Tab;
		if (moved.has(t.id)) continue;
		if (locked(t)) { res.skipped.push({ id: t.id, reason: "confirmed" }); continue; }
		const place = at(t);
		if (!inSubtree(place, scope)) { res.skipped.push({ id: t.id, reason: `not in scope "${scope}"` }); continue; }

		const here = place === scope ? scope : levelChild(place, scope);
		const there = levelChild(d.folder, scope); // null = the scope itself, or outside it
		// The scope itself, or a folder above it: not sure.
		const unsure = inSubtree(scope, d.folder);

		if (unsure) {
			if (here === scope) { if (clear(t)) res.cleared++; res.left++; }
			continue;
		}
		if (there !== null && there === here) { if (clear(t)) res.cleared++; continue; }
		if (d.p >= flagAt) {
			t.flag = { to: d.folder, p: Math.round(d.p) };
			if (d.why) t.flag.why = d.why;
			res.flagged++;
		} else if (here === scope) {
			if (clear(t)) res.cleared++;
			res.left++;
		}
	}

	// 4. Units at the scope's level without a decision.
	for (const t of lib.tabs) {
		if (tree.isUnitRoot(t) && tree.place(t) === scope && !locked(t) && !seen.has(t.id)) res.missing.push(t.id);
	}
	res.ok = true;
	return res;
}

function clear(t: Tab): boolean {
	if (!t.flag) return false;
	delete t.flag;
	return true;
}

// ── Viewer actions ────────────────────────────────────────────────────────

/**
 * Moves a tab (and everything under it) into a folder by hand ("" = the top level).
 * It goes to that folder in the tab's own window; a missing folder is made there.
 * Sets confirmed, except at the top level (not sorted).
 */
export function move(lib: Library, id: number, folder: string): string {
	const t = lib.tabs.find(t => t.id === id);
	if (!t) throw new Error(`No tab with id ${id}.`);
	if (folder && !knownFolders(new TabTree(lib)).has(folder)) throw new Error(`Folder "${folder}" does not exist.`);
	moveUnder(lib, id, ensureFolder(lib, t.win, t.grp, folder));
	delete t.flag;
	if (folder) t.confirmed = true;
	else delete t.confirmed;
	return folder;
}

/** Accepts the flag: moves the tab to flag.to and confirms it. */
export function acceptFlag(lib: Library, id: number): string {
	const t = lib.tabs.find(t => t.id === id);
	if (!t?.flag) throw new Error(`Tab ${id} has no flag.`);
	return move(lib, id, t.flag.to);
}

/** Dismisses the flag: keeps the tab where it is and confirms it there. */
export function dismissFlag(lib: Library, id: number): void {
	const t = lib.tabs.find(t => t.id === id);
	if (!t) throw new Error(`No tab with id ${id}.`);
	delete t.flag;
	if (new TabTree(lib).place(t) !== "") t.confirmed = true;
}

/** Makes a folder (and its parents) in a window. Returns its path. */
export function addFolder(lib: Library, path: string, opts: { win?: number; grp?: number; title?: string; desc?: string } = {}): string {
	const win = opts.win ?? lib.tabs[0]?.win ?? 0;
	const grp = opts.grp ?? lib.tabs.find(t => t.win === win)?.grp ?? 0;
	const last = path.slice(path.lastIndexOf("/") + 1);
	if (opts.title && slug(opts.title) !== last) throw new Error(`The title "${opts.title}" gives the folder id "${slug(opts.title)}", not "${last}".`);
	ensureFolder(lib, win, grp, path, p => (p === path ? { title: opts.title, desc: opts.desc } : undefined));
	return path;
}

// ── Reading ───────────────────────────────────────────────────────────────

export interface Row {
	id: number;
	depth: number;
	/**
	 * "folder" = a group tab (not sorted itself); "solo" = a single tab (moves at 80);
	 * "tree" = a tab with tabs under it (moves with them at 90); "child" = moves with the tab above it.
	 */
	shape: "folder" | "solo" | "tree" | "child";
	/** The folder path it is in ("" = the top level). */
	folder: string;
	host: string;
	title: string;
	url: string;
	panel: string;
	flag?: Tab["flag"];
	confirmed?: boolean;
}

export interface RowFilter {
	/** Only tabs in this folder or below it. */
	under?: string;
	/** Only tabs directly in this folder ("" = the top level). */
	at?: string;
	flagged?: boolean;
}

export function rows(lib: Library, filter: RowFilter = {}): Row[] {
	const tree = new TabTree(lib);
	const lvl = depths(lib);
	const panels = panelNames(lib);
	const out: Row[] = [];
	for (const t of lib.tabs) {
		const place = tree.place(t);
		if (filter.under !== undefined && !inSubtree(place, filter.under) && !(isFolder(t) && inSubtree(tree.folderPath(t), filter.under))) continue;
		if (filter.at !== undefined && place !== filter.at) continue;
		if (filter.flagged && !t.flag) continue;
		const row: Row = {
			id: t.id,
			depth: lvl.get(t.id) ?? 0,
			shape: isFolder(t) ? "folder" : !tree.isUnitRoot(t) ? "child" : tree.isCareful(t) ? "tree" : "solo",
			folder: place,
			host: host(t.url),
			title: t.title,
			url: t.url,
			panel: (t.panel && panels.get(t.panel)) ?? t.panel ?? "",
		};
		if (t.flag) row.flag = t.flag;
		if (t.confirmed) row.confirmed = true;
		out.push(row);
	}
	return out;
}

/**
 * Compact text, one tab per line, for an agent to read:
 * id, shape, tree indent and title, host, panel, folder ("/" = top level), marks.
 * The panel, the folder and the marks are hints only.
 */
export function rowsText(list: Row[], maxTitle = 120): string {
	return list
		.map(r => {
			const title = r.title.length > maxTitle ? r.title.slice(0, maxTitle - 1) + "…" : r.title;
			const mark = r.shape === "folder" ? "[folder] " : "";
			const extra = [r.confirmed ? "confirmed" : "", r.flag ? `flag→${r.flag.to} ${r.flag.p}` : ""].filter(Boolean).join(" ");
			return `${r.id}\t${r.shape}\t${"  ".repeat(r.depth)}${mark}${title}\t${r.host}\t${r.panel}\t${r.folder || "/"}${extra ? "\t" + extra : ""}`;
		})
		.join("\n");
}

export function panelNames(lib: Library): Map<string, string> {
	const out = new Map<string, string>();
	const sidebar = lib.source.snapshot.sidebar as { panels?: Record<string, { name?: unknown }> } | undefined;
	for (const [id, p] of Object.entries(sidebar?.panels ?? {})) {
		if (typeof p?.name === "string") out.set(id, p.name);
	}
	return out;
}

export interface FolderStat {
	path: string;
	name: string;
	desc: string;
	depth: number;
	/** Units directly in this folder. */
	direct: number;
	/** Tabs (not folders) in this folder or below it. */
	total: number;
}

export interface Stats {
	/** Tabs, without the folders. */
	tabs: number;
	/** Units at the top level, in no folder. */
	top: number;
	flagged: number;
	confirmed: number;
	/** Folder paths depth first, in file order. */
	folders: FolderStat[];
}

export function folderList(lib: Library, tree = new TabTree(lib)): FolderStat[] {
	const all = tree.folders();
	const kids = new Map<string, string[]>();
	for (const p of all.keys()) {
		const parent = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
		kids.set(parent, [...(kids.get(parent) ?? []), p]);
	}
	const direct = new Map<string, number>();
	const total = new Map<string, number>();
	for (const t of lib.tabs) {
		if (isFolder(t)) continue;
		const place = tree.place(t);
		if (tree.isUnitRoot(t)) direct.set(place, (direct.get(place) ?? 0) + 1);
		for (let p = place; p; p = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "") total.set(p, (total.get(p) ?? 0) + 1);
	}
	const out: FolderStat[] = [];
	const walk = (parent: string, depth: number) => {
		for (const p of kids.get(parent) ?? []) {
			const f = (all.get(p) as Tab[])[0] as Tab;
			const note = f.sb?.note;
			out.push({ path: p, name: f.title, desc: typeof note === "string" ? note : "", depth, direct: direct.get(p) ?? 0, total: total.get(p) ?? 0 });
			walk(p, depth + 1);
		}
	};
	walk("", 0);
	return out;
}

export function stats(lib: Library): Stats {
	const tree = new TabTree(lib);
	const tabs = lib.tabs.filter(t => !isFolder(t));
	return {
		tabs: tabs.length,
		top: tabs.filter(t => tree.isUnitRoot(t) && tree.place(t) === "").length,
		flagged: tabs.filter(t => t.flag).length,
		confirmed: tabs.filter(t => t.confirmed).length,
		folders: folderList(lib, tree),
	};
}
