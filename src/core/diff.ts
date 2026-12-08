// Compare two tab libraries (or a library and a converted snapshot). Pure.
// Tabs are paired by uid (sb.uid: the same browser tab across snapshots), then folders by
// folder path and pages by URL, in order (an import from Sidebery has no uids).
//
// moved   = the tab is under another tab or folder. Its children move with it and are
//           not listed again (their parent is the same).
// changed = a field differs: url, name, tags, note, flag, confirmed, pinned; the title
//           of a folder (a rename); a page title only with { titles: true }.

import { isFolder, Library, Tab, TabTree } from "./library";

export type Change = "added" | "removed" | "moved" | "changed";

export interface FieldChange {
	field: string;
	from: string;
	to: string;
}

export interface DiffItem {
	kind: Change;
	/** The tab in A (removed, moved, changed). */
	a?: Tab;
	/** The tab in B (added, moved, changed). */
	b?: Tab;
	folder: boolean;
	title: string;
	url: string;
	/** Where the tab is ("math", "math › Some parent tab", "/" = top level): in A and in B. */
	from?: string;
	to?: string;
	/** "changed": the fields that differ. */
	changes?: FieldChange[];
}

export interface LibDiff {
	items: DiffItem[];
	/** Paired tabs with no difference. */
	same: number;
	counts: Record<Change, number>;
	/** Folder paths only in A / only in B. */
	folders: { added: string[]; removed: string[] };
}

export interface DiffOptions {
	/** Also compare page titles (they change when a page loads or updates). */
	titles?: boolean;
}

const uidOf = (t: Tab): string | undefined => (typeof t.sb?.uid === "string" && t.sb.uid ? t.sb.uid : undefined);

function keyOf(tree: TabTree, t: Tab): string {
	return isFolder(t) ? `folder:${tree.folderPath(t)}` : `url:${t.url}`;
}

/** B id -> A id. */
function pairTabs(a: Library, ta: TabTree, b: Library, tb: TabTree): Map<number, number> {
	const out = new Map<number, number>();
	const used = new Set<number>();
	const aByUid = new Map<string, Tab>();
	for (const t of a.tabs) {
		const u = uidOf(t);
		if (u && !aByUid.has(u)) aByUid.set(u, t);
	}
	for (const t of b.tabs) {
		const u = uidOf(t);
		const m = u ? aByUid.get(u) : undefined;
		if (m && !used.has(m.id)) {
			out.set(t.id, m.id);
			used.add(m.id);
		}
	}
	const byKey = new Map<string, number[]>();
	for (const t of a.tabs) {
		if (used.has(t.id)) continue;
		const k = keyOf(ta, t);
		byKey.set(k, [...(byKey.get(k) ?? []), t.id]);
	}
	for (const t of b.tabs) {
		if (out.has(t.id)) continue;
		const id = byKey.get(keyOf(tb, t))?.shift();
		if (id !== undefined) out.set(t.id, id);
	}
	return out;
}

/** "/" (top level), "math", "math › <parent tab title>". */
function where(tree: TabTree, t: Tab): string {
	const p = tree.parent(t);
	const path = tree.place(t) || "/";
	return p && !isFolder(p) ? `${path} › ${short(p.title, 50)}` : path;
}

function short(s: string, n: number): string {
	return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

function fieldValue(t: Tab, f: string): string {
	const sb = t.sb ?? {};
	switch (f) {
		case "url":
			return t.url;
		case "title":
			return t.title;
		case "name":
			return typeof sb.customTitle === "string" ? sb.customTitle : "";
		case "tags":
			return Array.isArray(sb.tags) ? [...sb.tags].map(String).sort().join(", ") : "";
		case "note":
			return typeof sb.note === "string" ? sb.note : "";
		case "flag":
			return t.flag ? `${t.flag.to || "/"} ${t.flag.p}%` : "";
		case "confirmed":
			return t.confirmed ? "yes" : "";
		case "pinned":
			return sb.pinned ? "yes" : "";
		default:
			return "";
	}
}

export function diff(a: Library, b: Library, opts: DiffOptions = {}): LibDiff {
	const ta = new TabTree(a);
	const tb = new TabTree(b);
	const pairs = pairTabs(a, ta, b, tb); // b id -> a id
	const aToB = new Map([...pairs].map(([bi, ai]) => [ai, bi]));
	const items: DiffItem[] = [];
	let same = 0;
	const base = (t: Tab) => ({ folder: isFolder(t), title: t.title, url: t.url });

	for (const tB of b.tabs) {
		const ai = pairs.get(tB.id);
		const tA = ai !== undefined ? ta.byId.get(ai) : undefined;
		if (!tA) {
			items.push({ kind: "added", b: tB, ...base(tB), to: where(tb, tB) });
			continue;
		}
		// Moved: the parent (a tab or a folder) is another one, compared through the pairs.
		// A renamed folder is still the same parent: its tabs did not move.
		const pA = ta.parent(tA);
		const pB = tb.parent(tB);
		const moved = pA ? aToB.get(pA.id) !== pB?.id : !!pB;
		if (moved) items.push({ kind: "moved", a: tA, b: tB, ...base(tB), from: where(ta, tA), to: where(tb, tB) });

		const fields = ["url", "name", "tags", "note", "flag", "confirmed", "pinned"];
		if (isFolder(tB) || opts.titles) fields.unshift("title");
		// A move by hand also confirms the tab: that is part of the move, not a change.
		const changes = fields
			.map(field => ({ field, from: fieldValue(tA, field), to: fieldValue(tB, field) }))
			.filter(c => c.from !== c.to && !(moved && c.field === "confirmed"));
		if (changes.length) items.push({ kind: "changed", a: tA, b: tB, ...base(tB), changes });
		if (!moved && !changes.length) same++;
	}
	const pairedA = new Set(pairs.values());
	for (const tA of a.tabs) if (!pairedA.has(tA.id)) items.push({ kind: "removed", a: tA, ...base(tA), from: where(ta, tA) });

	const counts: Record<Change, number> = { added: 0, removed: 0, moved: 0, changed: 0 };
	for (const it of items) counts[it.kind]++;
	const fa = new Set(ta.folders().keys());
	const fb = new Set(tb.folders().keys());
	return {
		items,
		same,
		counts,
		folders: { added: [...fb].filter(p => !fa.has(p)), removed: [...fa].filter(p => !fb.has(p)) },
	};
}

const SIGN: Record<Change, string> = { added: "+", removed: "-", moved: ">", changed: "~" };

/** One line per difference: sign, id (in B; in A for removed), title, detail. For scripts and agents. */
export function diffText(d: LibDiff): string {
	const out = [`${d.counts.added} added, ${d.counts.removed} removed, ${d.counts.moved} moved, ${d.counts.changed} changed, ${d.same} same`];
	if (d.folders.added.length) out.push(`folders only in B: ${d.folders.added.join(", ")}`);
	if (d.folders.removed.length) out.push(`folders only in A: ${d.folders.removed.join(", ")}`);
	for (const it of d.items) out.push(`${SIGN[it.kind]} ${(it.b ?? it.a)!.id}\t${it.folder ? "[folder] " : ""}${short(it.title, 90)}\t${detail(it)}`);
	return out.join("\n");
}

/** The detail of one difference, as text. */
export function detail(it: DiffItem): string {
	switch (it.kind) {
		case "added":
			return `in ${it.to}`;
		case "removed":
			return `was in ${it.from}`;
		case "moved":
			return `${it.from} → ${it.to}`;
		case "changed":
			return (it.changes ?? []).map(c => `${c.field}: ${short(c.from, 40) || "∅"} → ${short(c.to, 40) || "∅"}`).join("; ");
	}
}
