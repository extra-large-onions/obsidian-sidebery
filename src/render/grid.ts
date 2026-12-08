// Grid views: one section per window/panel or per folder, then cards.

import type { Tab } from "../core/library";
import { card, Ctx } from "./parts";

function section(el: HTMLElement, ctx: Ctx, title: string, tabs: Tab[], hint?: string): number {
	const list = ctx.match ? tabs.filter(ctx.match) : tabs;
	if (!list.length) return 0;
	const s = el.createDiv({ cls: "sbt-section" });
	const h = s.createDiv({ cls: "sbt-section-head" });
	h.createSpan({ text: title });
	h.createSpan({ cls: "sbt-count", text: String(list.length) });
	if (hint) h.title = hint;
	const grid = s.createDiv({ cls: "sbt-grid" });
	for (const t of list) card(grid, ctx, t);
	return list.length;
}

export function browserGrid(el: HTMLElement, ctx: Ctx): number {
	const m = ctx.model;
	let n = 0;
	for (const g of m.groups) {
		const win = `${m.privateWins.has(g.win) ? "Private window" : "Window"} ${g.win + 1}`;
		n += section(el, ctx, `${win} › ${g.panelName}`, g.tabs);
	}
	return n;
}

export function folderGrid(el: HTMLElement, ctx: Ctx): number {
	const m = ctx.model;
	const withKids = (list: Tab[]) => list.flatMap(t => [t, ...m.tree.descendants(t.id).filter(d => !m.isGroup(d))]);
	let n = 0;
	for (const f of m.folders) {
		const tabs = m.direct.get(f.path);
		if (tabs?.length) n += section(el, ctx, m.path(f.path), withKids(tabs), f.desc || f.path);
	}
	const loose = m.direct.get("");
	if (loose?.length) n += section(el, ctx, "Top level (in no folder)", withKids(loose));
	return n;
}
