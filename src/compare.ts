// Compare two snapshots in Obsidian: tab libraries and Sidebery snapshots in the vault,
// and (through the bridge) the open tabs and the snapshots stored in Tree Tabs.

import { App, FuzzySuggestModal, Modal, Notice, Plugin, TFile } from "obsidian";
import { isSnapshot } from "./core/sidebery";
import { fromSnapshot, isLibrary, Library, parse } from "./core/library";
import { Change, detail, diff, DiffItem } from "./core/diff";
import { libraryFiles, snapshotCandidates } from "./files";
import { rpc } from "./browser";

/** One side of a comparison. */
export interface Side {
	label: string;
	hint: string;
	load(): Promise<Library>;
}

export function fileSide(app: App, file: TFile): Side {
	return {
		label: file.path,
		hint: "vault",
		async load() {
			const text = (await app.vault.read(file)).replace(/^﻿/, "");
			const data: unknown = JSON.parse(text);
			if (isLibrary(data)) return parse(text);
			if (isSnapshot(data)) return fromSnapshot(data, { file: file.name });
			throw new Error(`${file.name} is neither a tab library nor a Sidebery snapshot.`);
		},
	};
}

interface SnapInfo {
	id: string;
	time: number;
	kind: string;
	auto?: boolean;
	file?: string;
	tabs: number;
}

function browserSide(ref: string, label: string, hint: string): Side {
	return {
		label,
		hint,
		async load() {
			// The bridge converts the snapshot to a library; it takes no new snapshot.
			return parse(JSON.stringify(await rpc<Library>({ op: "getLibrary", snap: ref })));
		},
	};
}

/** All sides: vault files first, then the browser (when the bridge answers). */
export async function allSides(app: App): Promise<Side[]> {
	const vault = [...libraryFiles(app), ...snapshotCandidates(app)].map(f => fileSide(app, f));
	let browser: Side[] = [];
	try {
		const list = await rpc<SnapInfo[]>({ op: "snapList" });
		browser = [
			browserSide("live", "Open tabs (now)", "browser"),
			...list.map(s => browserSide(s.id, `${new Date(s.time).toLocaleString()} · ${s.tabs} tabs · ${s.kind}${s.auto ? " auto" : ""}${s.file ? ` · ${s.file}` : ""}`, "Tree Tabs snapshot")),
		];
	} catch { /* no bridge: vault files only */ }
	return [...vault, ...browser];
}

class SidePicker extends FuzzySuggestModal<Side> {
	constructor(app: App, private sides: Side[], placeholder: string, private done: (s: Side) => void) {
		super(app);
		this.setPlaceholder(placeholder);
	}

	getItems(): Side[] {
		return this.sides;
	}

	getItemText(s: Side): string {
		return `${s.label}  (${s.hint})`;
	}

	onChooseItem(s: Side): void {
		this.done(s);
	}
}

/** Pick A (unless given), then B, then show the differences. */
export async function compare(plugin: Plugin, a?: Side): Promise<void> {
	const sides = await allSides(plugin.app);
	const pickB = (A: Side) =>
		new SidePicker(plugin.app, sides.filter(s => s.label !== A.label), `Compare ${A.label} with… (B, usually the newer one)`, B => new DiffModal(plugin.app, A, B).open()).open();
	if (a) pickB(a);
	else new SidePicker(plugin.app, sides, "Compare: pick A (usually the older one)", pickB).open();
}

const KINDS: Change[] = ["added", "removed", "moved", "changed"];
const SIGN: Record<Change, string> = { added: "+", removed: "−", moved: "↕", changed: "~" };

export class DiffModal extends Modal {
	private show = new Set<Change>(KINDS);
	private titles = false;

	constructor(app: App, private a: Side, private b: Side) {
		super(app);
	}

	onOpen(): void {
		this.modalEl.addClass("sbt-diff-modal");
		this.setTitle("Compare snapshots");
		void this.render();
	}

	private async render(): Promise<void> {
		const el = this.contentEl;
		el.empty();
		el.createDiv({ cls: "sbt-diff-loading", text: "Loading…" });
		let A: Library, B: Library;
		try {
			[A, B] = await Promise.all([this.a.load(), this.b.load()]);
		} catch (e) {
			el.empty();
			new Notice((e as Error).message, 8000);
			el.createDiv({ cls: "sbt-diff-empty", text: (e as Error).message });
			return;
		}
		const d = diff(A, B, { titles: this.titles });
		el.empty();

		const head = el.createDiv({ cls: "sbt-diff-head" });
		head.createDiv({ text: `A: ${this.a.label}` });
		head.createDiv({ text: `B: ${this.b.label}` });
		const swap = head.createEl("button", { text: "Swap A and B" });
		swap.onclick = () => {
			[this.a, this.b] = [this.b, this.a];
			void this.render();
		};

		const sum = el.createDiv({ cls: "sbt-diff-sum" });
		for (const k of KINDS) {
			const lab = sum.createEl("label", { cls: `sbt-d-${k}` });
			const cb = lab.createEl("input", { type: "checkbox" });
			cb.checked = this.show.has(k);
			cb.onchange = () => {
				if (cb.checked) this.show.add(k);
				else this.show.delete(k);
				void this.render();
			};
			lab.appendText(` ${d.counts[k]} ${k}`);
		}
		sum.createSpan({ text: `${d.same} same` });
		const tl = sum.createEl("label", { cls: "sbt-diff-opt" });
		const tcb = tl.createEl("input", { type: "checkbox" });
		tcb.checked = this.titles;
		tcb.onchange = () => {
			this.titles = tcb.checked;
			void this.render();
		};
		tl.appendText(" compare page titles");

		if (d.folders.added.length || d.folders.removed.length) {
			const f = el.createDiv({ cls: "sbt-diff-folders" });
			if (d.folders.added.length) f.createDiv({ cls: "sbt-d-added", text: `New folders in B: ${d.folders.added.join(", ")}` });
			if (d.folders.removed.length) f.createDiv({ cls: "sbt-d-removed", text: `Folders only in A: ${d.folders.removed.join(", ")}` });
		}

		const list = el.createDiv({ cls: "sbt-diff-list" });
		const items = d.items.filter(i => this.show.has(i.kind));
		for (const it of items) this.row(list, it);
		if (!items.length) list.createDiv({ cls: "sbt-diff-empty", text: d.items.length ? "Nothing of the chosen kinds." : "No differences." });
	}

	private row(list: HTMLElement, it: DiffItem): void {
		const r = list.createDiv({ cls: `sbt-diff-row sbt-d-${it.kind}` });
		r.createSpan({ cls: "sbt-diff-sign", text: SIGN[it.kind] });
		const t = r.createSpan({ cls: "sbt-diff-title", text: it.folder ? `📁 ${it.title}` : it.title });
		t.title = it.url;
		if (!it.folder && /^https?:/.test(it.url)) {
			t.addClass("is-link");
			t.onclick = () => window.open(it.url, "_blank");
		}
		r.createSpan({ cls: "sbt-diff-detail", text: detail(it) });
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
