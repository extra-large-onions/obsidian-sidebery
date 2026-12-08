// Shared parts of the views: favicon, chips, flag badge, tab row, card.

import { setIcon } from "obsidian";
import type { Tab } from "../core/library";
import type { GroupMode, Settings } from "../settings";
import { CONTAINER_COLORS, flagColor, Model } from "./model";

/** What a renderer needs from the view. */
export interface Ctx {
	model: Model;
	settings: Settings;
	group: GroupMode;
	/** null = no search and no filter. */
	match: ((t: Tab) => boolean) | null;
	isOpen(key: string, byDefault: boolean): boolean;
	setOpen(key: string, open: boolean): void;
	menu(e: MouseEvent, t: Tab): void;
}

export function faviconUrl(ctx: Ctx, t: Tab, size: number): string | null {
	const src = ctx.settings.favicons;
	if (src === "off" || ctx.model.privateWins.has(t.win)) return null;
	let u: URL;
	try {
		u = new URL(t.url);
	} catch {
		return null;
	}
	if (u.protocol !== "http:" && u.protocol !== "https:") return null;
	const cont = ctx.model.container(t);
	if (cont && privateContainers(ctx.settings).has(cont.name.toLowerCase())) return null;
	const h = encodeURIComponent(u.hostname);
	return src === "google"
		? `https://www.google.com/s2/favicons?domain=${h}&sz=${size}`
		: `https://icons.duckduckgo.com/ip3/${h}.ico`;
}

let cachedList = "";
let cachedSet = new Set<string>();
function privateContainers(s: Settings): Set<string> {
	if (s.privateContainers !== cachedList) {
		cachedList = s.privateContainers;
		cachedSet = new Set(s.privateContainers.split(",").map(x => x.trim().toLowerCase()).filter(Boolean));
	}
	return cachedSet;
}

export function favicon(parent: HTMLElement, ctx: Ctx, t: Tab, size: number): void {
	const box = parent.createSpan({ cls: "sbt-favicon" });
	box.style.width = box.style.height = `${size}px`;
	const fallback = () => {
		box.empty();
		setIcon(box, ctx.model.isGroup(t) ? "folder" : t.url.startsWith("file:") ? "file" : "globe");
	};
	const url = ctx.model.isGroup(t) ? null : faviconUrl(ctx, t, size >= 24 ? 64 : 32);
	if (!url) return fallback();
	const img = box.createEl("img", { attr: { src: url, alt: "", loading: "lazy", referrerpolicy: "no-referrer" } });
	img.width = size;
	img.height = size;
	img.onerror = fallback;
}

export function flagBadge(parent: HTMLElement, ctx: Ctx, t: Tab): void {
	if (!t.flag) return;
	const b = parent.createSpan({ cls: "sbt-flag", text: `→ ${ctx.model.path(t.flag.to)} ${t.flag.p}%` });
	b.style.setProperty("--sbt-flag", flagColor(t.flag.p));
	b.title = t.flag.why ? `${t.flag.why}\n(${t.flag.p}% sure)` : `${t.flag.p}% sure`;
}

/** Panel chip (folder grouping), tags, note, plus state marks. */
export function chips(parent: HTMLElement, ctx: Ctx, t: Tab): void {
	const m = ctx.model;
	const cont = m.container(t);
	if (cont) {
		const dot = parent.createSpan({ cls: "sbt-container" });
		dot.style.backgroundColor = CONTAINER_COLORS[cont.color] ?? CONTAINER_COLORS.toolbar ?? "";
		dot.title = `Container: ${cont.name}`;
	}
	const dup = m.dupes.get(t.url);
	if (dup) parent.createSpan({ cls: "sbt-dup", text: `×${dup}`, attr: { title: `The same URL is open in ${dup} tabs.` } });
	if (ctx.group === "folder" && t.panel) {
		parent.createSpan({ cls: "sbt-chip is-panel", text: m.panels.get(t.panel) ?? t.panel, attr: { title: "Sidebery panel" } });
	}
	const tags = t.sb?.tags;
	if (Array.isArray(tags)) for (const tag of tags) parent.createSpan({ cls: "sbt-chip is-tag", text: `#${String(tag)}` });
	const note = t.sb?.note;
	if (typeof note === "string" && note && !m.isGroup(t)) {
		const n = parent.createSpan({ cls: "sbt-mark", attr: { title: note } });
		setIcon(n, "sticky-note");
	}
	if (t.confirmed) {
		const s = parent.createSpan({ cls: "sbt-mark", attr: { title: "Placed by you. A re-check leaves it; the next sort uses it as a hint." } });
		setIcon(s, "check");
	}
	flagBadge(parent, ctx, t);
}

export function openUrl(t: Tab): void {
	if (t.url.startsWith("about:") || t.url.startsWith("moz-extension:")) return;
	window.open(t.url, "_blank");
}

/** One tab row in a tree. */
export function tabRow(parent: HTMLElement, ctx: Ctx, t: Tab, dim: boolean): HTMLElement {
	const row = parent.createDiv({ cls: "sbt-row sbt-tab" });
	if (dim) row.addClass("is-dim");
	if (ctx.model.isGroup(t)) row.addClass("is-group");
	if (t.flag) {
		row.addClass("is-flagged");
		row.style.setProperty("--sbt-flag", flagColor(t.flag.p));
	}
	row.createSpan({ cls: "sbt-twisty" });
	favicon(row, ctx, t, 16);
	const title = row.createSpan({ cls: "sbt-title", text: t.title || t.url });
	const trail = ctx.model.trail(t);
	title.title = trail ? `${trail}\n${t.url}` : t.url;
	if (ctx.model.isGroup(t)) {
		const d = ctx.model.desc(ctx.model.tree.folderPath(t));
		if (d) row.createSpan({ cls: "sbt-desc", text: d });
	}
	chips(row.createSpan({ cls: "sbt-chips" }), ctx, t);
	row.addEventListener("contextmenu", e => {
		e.preventDefault();
		ctx.menu(e, t);
	});
	title.addEventListener("click", e => {
		e.stopPropagation();
		openUrl(t);
	});
	return row;
}

export function card(parent: HTMLElement, ctx: Ctx, t: Tab): void {
	const c = parent.createDiv({ cls: "sbt-card" });
	if (t.flag) {
		c.addClass("is-flagged");
		c.style.setProperty("--sbt-flag", flagColor(t.flag.p));
	}
	if (ctx.model.isGroup(t)) c.addClass("is-group");
	const trail = ctx.model.trail(t);
	if (trail) c.createDiv({ cls: "sbt-card-path", text: trail, attr: { title: trail } });
	const head = c.createDiv({ cls: "sbt-card-head" });
	favicon(head, ctx, t, 32);
	head.createSpan({ cls: "sbt-card-host", text: ctx.model.host(t) || t.url.split(":")[0] || "" });
	c.createDiv({ cls: "sbt-card-title", text: t.title || t.url, attr: { title: t.url } });
	chips(c.createDiv({ cls: "sbt-chips" }), ctx, t);
	c.addEventListener("click", () => openUrl(t));
	c.addEventListener("contextmenu", e => {
		e.preventDefault();
		ctx.menu(e, t);
	});
}

/** A collapsible tree node. Children render only when the node is open. */
export function node(
	parent: HTMLElement,
	ctx: Ctx,
	key: string,
	openByDefault: boolean,
	head: (el: HTMLElement) => HTMLElement,
	body: ((el: HTMLElement) => void) | null,
): void {
	const li = parent.createDiv({ cls: "sbt-node" });
	const row = head(li);
	if (!body) return;
	const twisty = row.querySelector(".sbt-twisty") as HTMLElement | null;
	twisty?.addClass("has-kids");
	const kids = li.createDiv({ cls: "sbt-kids" });
	let rendered = false;
	const show = (open: boolean) => {
		if (open && !rendered) {
			body(kids);
			rendered = true;
		}
		kids.toggleClass("is-closed", !open);
		if (twisty) {
			twisty.empty();
			setIcon(twisty, open ? "chevron-down" : "chevron-right");
		}
	};
	// While searching, everything that shows is open.
	show(ctx.match ? true : ctx.isOpen(key, openByDefault));
	row.addEventListener("click", e => {
		if ((e.target as HTMLElement).closest(".sbt-title, .sbt-chips")) return;
		const open = kids.hasClass("is-closed");
		ctx.setOpen(key, open);
		show(open);
	});
}

export function headRow(parent: HTMLElement, cls: string, icon: string, label: string, count: string, title?: string): HTMLElement {
	const row = parent.createDiv({ cls: `sbt-row ${cls}` });
	row.createSpan({ cls: "sbt-twisty" });
	setIcon(row.createSpan({ cls: "sbt-head-icon" }), icon);
	row.createSpan({ cls: "sbt-head-label", text: label });
	row.createSpan({ cls: "sbt-count", text: count });
	if (title) row.title = title;
	return row;
}
