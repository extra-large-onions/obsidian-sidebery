// Tree views: browser (window → panel → Sidebery tree) and folder (folder paths → tabs).

import type { Tab } from "../core/library";
import { Ctx, headRow, node, tabRow } from "./parts";

/** Kids to show under a tab, and whether a tab or something under it matches. */
function visibility(ctx: Ctx, kidsOf: (t: Tab) => Tab[]) {
	const memo = new Map<number, boolean>();
	const shows = (t: Tab): boolean => {
		if (!ctx.match) return true;
		let v = memo.get(t.id);
		if (v === undefined) {
			memo.set(t.id, false); // guard against cycles
			v = ctx.match(t) || kidsOf(t).some(shows);
			memo.set(t.id, v);
		}
		return v;
	};
	return shows;
}

function tabNode(el: HTMLElement, ctx: Ctx, t: Tab, kidsOf: (t: Tab) => Tab[], shows: (t: Tab) => boolean): void {
	const kids = kidsOf(t).filter(shows);
	const folded = t.sb?.folded === true;
	node(
		el, ctx, `t${t.id}`, !folded,
		li => tabRow(li, ctx, t, !!ctx.match && !ctx.match(t)),
		kids.length ? body => kids.forEach(k => tabNode(body, ctx, k, kidsOf, shows)) : null,
	);
}

export function browserTree(el: HTMLElement, ctx: Ctx): number {
	const m = ctx.model;
	const kidsOf = (t: Tab) => m.kids(t.id);
	const shows = visibility(ctx, kidsOf);
	let shown = 0;
	for (const win of m.windows) {
		const groups = m.groups.filter(g => g.win === win);
		const roots = new Map(groups.map(g => [g, g.tabs.filter(t => !m.tree.hasParent(t) || m.tree.byId.get(t.parent as number)?.grp !== t.grp).filter(shows)]));
		const count = groups.reduce((n, g) => n + (ctx.match ? g.tabs.filter(ctx.match).length : g.tabs.length), 0);
		if (ctx.match && !count) continue;
		shown += count;
		const priv = m.privateWins.has(win);
		node(
			el, ctx, `w${win}`, true,
			li => headRow(li, "sbt-window", priv ? "venetian-mask" : "app-window", `${priv ? "Private window" : "Window"} ${win + 1}`, String(count)),
			body => {
				for (const g of groups) {
					const r = roots.get(g) ?? [];
					if (ctx.match && !r.length) continue;
					const n = ctx.match ? g.tabs.filter(ctx.match).length : g.tabs.length;
					node(
						body, ctx, `g${win}/${g.grp}`, true,
						li => headRow(li, "sbt-panel", "panel-left", g.panelName, String(n)),
						r.length ? b => r.forEach(t => tabNode(b, ctx, t, kidsOf, shows)) : null,
					);
				}
			},
		);
	}
	return shown;
}

/** Folders merged across windows (a folder path is one node), then the tabs in each. */
export function folderTree(el: HTMLElement, ctx: Ctx): number {
	const m = ctx.model;
	// Inside a unit, show the tabs under it; folders are shown as nodes of their own.
	const kidsOf = (t: Tab) => m.kids(t.id).filter(k => !m.isGroup(k));
	const shows = visibility(ctx, kidsOf);
	const matched = new Map<string, number>();
	const tabs = m.lib.tabs.filter(t => !m.isGroup(t));
	if (ctx.match) {
		for (const t of tabs) {
			if (!ctx.match(t)) continue;
			for (let p = m.tree.place(t); p; p = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "") matched.set(p, (matched.get(p) ?? 0) + 1);
		}
	}
	const count = (p: string) => (ctx.match ? matched.get(p) ?? 0 : m.folderByPath.get(p)?.total ?? 0);
	const subs = (p: string) => m.folders.filter(f => (f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "") === p).map(f => f.path);

	const folder = (parent: HTMLElement, p: string, depth: number) => {
		if (ctx.match && !count(p)) return;
		const kids = subs(p);
		const roots = (m.direct.get(p) ?? []).filter(shows);
		const desc = m.desc(p);
		node(
			parent, ctx, `f:${p}`, depth === 0,
			li => {
				const row = headRow(li, "sbt-cat", "folder", m.folderByPath.get(p)?.name ?? p, String(count(p)), desc ? `${p}\n${desc}` : p);
				if (desc) row.createSpan({ cls: "sbt-desc", text: desc });
				return row;
			},
			kids.length || roots.length
				? body => {
					kids.forEach(s => folder(body, s, depth + 1));
					roots.forEach(t => tabNode(body, ctx, t, kidsOf, shows));
				}
				: null,
		);
	};
	for (const p of subs("")) folder(el, p, 0);
	const loose = (m.direct.get("") ?? []).filter(shows);
	if (loose.length) {
		const n = ctx.match ? loose.reduce((a, t) => a + [t, ...m.tree.descendants(t.id)].filter(x => ctx.match!(x)).length, 0) : loose.reduce((a, t) => a + 1 + m.tree.descendants(t.id).length, 0);
		node(
			el, ctx, "f:", true,
			li => headRow(li, "sbt-cat is-index", "inbox", "Top level (in no folder)", String(n)),
			body => loose.forEach(t => tabNode(body, ctx, t, kidsOf, shows)),
		);
	}
	return ctx.match ? tabs.filter(ctx.match).length : tabs.length;
}
