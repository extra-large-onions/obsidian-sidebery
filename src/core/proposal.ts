// The folder proposal note: skill step 1 writes it, you edit and approve it, skill step 2
// reads it back. Plain Markdown so it is easy to edit in Obsidian.
//
// ---
// status: proposed            ← set to "approved" when you are done
// library: snapshot-….tabs.json
// scope: ""                   ← "" = top level, or a folder path such as game-dev
// ---
// ## Folders
// - `game-dev` | Game dev | topic | Making games. Not playing or reviews.
//     - ~12 tabs, e.g. "Godot unit testing", "GUT quick start"
//     - `game-dev/code` | Code | topic | Engine and gameplay code.
//
// Only lines of the form "- `id` | name | kind | desc" under "## Folders" are read.
// The id is the folder path: each part is the folder name in lowercase, with "-" for
// spaces ("Game dev" → game-dev). Everything else is for you.

import { dissolve, ensureFolder, inSubtree, isFolder, isValidPath, Library, moveUnder, parentOf, slug, TabTree, validate } from "./library";

export interface ProposedFolder {
	/** The folder path, e.g. "game-dev/code". */
	id: string;
	/** The folder title; its slug must be the last part of the id. Default: the last part. */
	name?: string;
	/** topic, origin or form: how the folder splits. A note for you; not stored. */
	kind?: string;
	/** What goes in, and what goes elsewhere. Stored as the folder's note. */
	desc?: string;
	/** Estimated number of tabs. */
	count?: number;
	/** Example tab titles. */
	examples?: string[];
}

export interface Proposal {
	status: "proposed" | "approved" | string;
	library?: string;
	scope: string;
	folders: ProposedFolder[];
	rejected?: { name: string; why: string }[];
	notes?: string[];
}

const LINE = /^\s*[-*]\s+`([^`]+)`\s*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|\s*(.*?)\s*$/;

export function formatProposal(p: Proposal): string {
	const out: string[] = [
		"---",
		`status: ${p.status}`,
		...(p.library ? [`library: ${JSON.stringify(p.library)}`] : []),
		`scope: ${JSON.stringify(p.scope)}`,
		"---",
		"",
		"# Folder proposal",
		"",
		"Edit the list below: rename, merge, delete, add, rewrite the descriptions.",
		"Keep each folder on one line: `- \\`id\\` | name | kind | desc`. Indent subfolders under their parent.",
		"The id is the folder path: the name in lowercase with \"-\" for spaces (Game dev → game-dev). Change both together.",
		"This is a fresh list for this sort: folders in the scope that are not in the list are removed (their tabs stay, one level up), and every tab in the scope is sorted again.",
		"When you are done, set `status: approved` at the top. The sort does not start before that.",
		"",
		"## Folders",
		"",
	];
	for (const c of p.folders) {
		const depth = c.id.split("/").length - 1 - (p.scope ? p.scope.split("/").length : 0);
		const pad = "\t".repeat(Math.max(0, depth));
		out.push(`${pad}- \`${c.id}\` | ${c.name ?? ""} | ${c.kind ?? ""} | ${(c.desc ?? "").replace(/\s+/g, " ")}`);
		const ex = (c.examples ?? []).map(e => `"${e.replace(/\s+/g, " ").slice(0, 80)}"`).join(", ");
		if (c.count !== undefined || ex) out.push(`${pad}\t- ${c.count !== undefined ? `~${c.count} tabs` : ""}${c.count !== undefined && ex ? ", e.g. " : ex ? "e.g. " : ""}${ex}`);
	}
	if (p.rejected?.length) {
		out.push("", "## Rejected", "");
		for (const r of p.rejected) out.push(`- ${r.name}: ${r.why}`);
	}
	if (p.notes?.length) {
		out.push("", "## Notes", "");
		for (const n of p.notes) out.push(`- ${n}`);
	}
	return out.join("\n") + "\n";
}

export function parseProposal(text: string): Proposal {
	const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
	const meta = new Map<string, string>();
	for (const line of (fm?.[1] ?? "").split(/\r?\n/)) {
		const m = /^(\w+):\s*(.*)$/.exec(line.trim());
		if (m) meta.set(m[1] as string, unquote((m[2] as string).trim()));
	}
	const folders: ProposedFolder[] = [];
	let inList = false;
	for (const line of text.slice(fm ? fm[0].length : 0).split(/\r?\n/)) {
		const h = /^##\s+(.*)$/.exec(line);
		if (h) {
			// "Categories" is the heading of notes from before folders.
			inList = ["folders", "categories"].includes((h[1] as string).trim().toLowerCase());
			continue;
		}
		if (!inList) continue;
		const m = LINE.exec(line);
		if (!m) continue;
		const c: ProposedFolder = { id: (m[1] as string).trim() };
		if (m[2]) c.name = m[2];
		if (m[3]) c.kind = m[3];
		if (m[4]) c.desc = m[4];
		folders.push(c);
	}
	return { status: meta.get("status") ?? "", library: meta.get("library"), scope: meta.get("scope") ?? "", folders };
}

function unquote(s: string): string {
	if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
		try {
			return JSON.parse(s) as string;
		} catch {
			return s.slice(1, -1);
		}
	}
	return s;
}

export interface ProposalCheck {
	ok: boolean;
	errors: string[];
}

export function checkProposal(lib: Library, p: Proposal): ProposalCheck {
	const errors: string[] = [];
	const tree = new TabTree(lib);
	if (p.status !== "approved") errors.push(`The proposal is not approved (status: ${p.status || "missing"}). Ask the user to review it and set "status: approved".`);
	if (p.scope && !tree.folders().has(p.scope)) errors.push(`Scope "${p.scope}" is not a folder in the library.`);
	if (!p.folders.length) errors.push("The proposal lists no folders.");
	const ids = new Set(p.folders.map(c => c.id));
	for (const c of p.folders) {
		if (!c.id || !isValidPath(c.id)) errors.push(`"${c.id}" is not a valid folder path (lowercase a-z, 0-9, "-", "/").`);
		else if (!inSubtree(c.id, p.scope) || c.id === p.scope) errors.push(`"${c.id}" is not below the scope "${p.scope}".`);
		else {
			const parent = parentOf(c.id);
			if (parent !== p.scope && !ids.has(parent)) errors.push(`"${c.id}" has no parent "${parent}" in the list.`);
			const last = c.id.slice(c.id.lastIndexOf("/") + 1);
			if (c.name && slug(c.name) !== last) errors.push(`"${c.id}": the name "${c.name}" gives the id "${slug(c.name)}". Make the last part of the id match the name.`);
		}
	}
	if (ids.size !== p.folders.length) errors.push("An id appears twice.");
	return { ok: errors.length === 0, errors };
}

/**
 * Starts a fresh sort of the scope with an approved proposal:
 * - every unit in the scope goes back to the scope's level, without flag or "confirmed";
 * - folders below the scope that are not in the proposal are removed;
 * - the proposal's folders exist (made in the first window of the scope when missing),
 *   with the proposal's names and descriptions;
 * - flags elsewhere that point into the scope are dropped.
 * The old places, panels and hand moves are hints for the decisions: read rows() before this.
 */
export function applyProposal(lib: Library, p: Proposal): { ok: boolean; errors: string[]; changes: string[] } {
	const check = checkProposal(lib, p);
	if (!check.ok) return { ok: false, errors: check.errors, changes: [] };
	const changes: string[] = [];
	const ids = new Set(p.folders.map(c => c.id));
	const below = (path: string) => path !== p.scope && inSubtree(path, p.scope);

	// 1. Reset the units of the scope; lift the ones in subfolders to the scope's level.
	let tree = new TabTree(lib);
	const units = lib.tabs.filter(t => tree.isUnitRoot(t) && inSubtree(tree.place(t), p.scope));
	const unitIds = new Set(units.map(t => t.id));
	let reset = 0;
	for (const t of units) {
		if (tree.place(t) !== p.scope || t.flag || t.confirmed) reset++;
		delete t.flag;
		delete t.confirmed;
	}
	for (const t of lib.tabs) if (!unitIds.has(t.id) && t.flag && below(t.flag.to)) delete t.flag;
	for (const t of units) {
		tree = new TabTree(lib);
		if (tree.place(t) === p.scope) continue;
		moveUnder(lib, t.id, ensureFolder(lib, t.win, t.grp, p.scope));
	}

	// 2. Remove the folders below the scope that the proposal does not keep.
	tree = new TabTree(lib);
	const gone = lib.tabs.filter(t => isFolder(t) && below(tree.folderPath(t)) && !ids.has(tree.folderPath(t)));
	const droppedPaths = [...new Set(gone.map(f => tree.folderPath(f)))];
	for (const f of [...gone].reverse()) dissolve(lib, f.id);

	// 3. Make the proposal's folders; set names and descriptions.
	const home = units[0] ?? lib.tabs[0];
	const win = home?.win ?? 0;
	const grp = home?.grp ?? 0;
	const meta = new Map(p.folders.map(c => [c.id, { title: c.name, desc: c.desc }]));
	tree = new TabTree(lib);
	const had = new Set(tree.folders().keys());
	const sorted = [...p.folders].sort((a, b) => a.id.split("/").length - b.id.split("/").length);
	for (const c of sorted) if (!had.has(c.id)) ensureFolder(lib, win, grp, c.id, path => meta.get(path));
	tree = new TabTree(lib);
	for (const [path, list] of tree.folders()) {
		const m = meta.get(path);
		if (!m) continue;
		for (const f of list) {
			if (m.title) f.title = m.title;
			if (m.desc) f.sb = { ...(f.sb ?? {}), note: m.desc };
		}
	}

	const kept = p.folders.filter(c => had.has(c.id)).length;
	changes.push(`Fresh sort of ${p.scope ? `"${p.scope}"` : "the top level"}: ${p.folders.length} folders (${kept} existed, ${p.folders.length - kept} new, ${droppedPaths.length} old ones removed).`);
	if (droppedPaths.length) changes.push(`Removed: ${droppedPaths.join(", ")}.`);
	changes.push(`${units.length} unit(s) at ${p.scope ? `"${p.scope}"` : "the top level"} to sort (${reset} reset from a folder, flag or hand move).`);
	changes.push(...validate(lib, { fix: true }).fixed);
	return { ok: true, errors: [], changes };
}
