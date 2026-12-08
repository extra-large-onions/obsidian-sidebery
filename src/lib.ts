// lib.cjs: the tab library API for scripts (the sorting agent, tests).
// Same core as the plugin, plus file access through Node's fs.
//
//   const lib = require("./.obsidian/plugins/obsidian-sidebery/lib.cjs");
//   const L = lib.load("snapshot-2026.10.31-09.32.47.tabs.json");

import * as fs from "fs";
import * as crypto from "crypto";
import * as nodePath from "path";
import { checkSnapshot, isSnapshot } from "./core/sidebery";
import { fromSnapshot, isLibrary, Library, parse, stringify, toSnapshot, validate } from "./core/library";
import { formatProposal, parseProposal, Proposal } from "./core/proposal";

export * from "./core/sidebery";
export * from "./core/library";
export * from "./core/sort";
export * from "./core/proposal";
export * from "./core/diff";

const loaded = new WeakMap<Library, { path: string; hash: string }>();

function readText(path: string): string {
	return fs.readFileSync(path, "utf8").replace(/^﻿/, "");
}

function sha(text: string): string {
	return crypto.createHash("sha256").update(text).digest("hex");
}

function writeAtomic(path: string, text: string): void {
	const tmp = `${path}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, text, "utf8");
	fs.renameSync(tmp, path);
}

function base(path: string, ext: RegExp): string {
	return path.replace(ext, "");
}

/** Reads a library. A Sidebery snapshot is converted in memory (not saved). */
export function load(path: string): Library {
	const text = readText(path);
	const data: unknown = JSON.parse(text);
	if (isLibrary(data)) {
		const lib = parse(text);
		loaded.set(lib, { path, hash: sha(text) });
		return lib;
	}
	if (isSnapshot(data)) return fromSnapshot(data, { file: path.split(/[\\/]/).pop() });
	throw new Error(`${path} is neither a tab library nor a Sidebery snapshot.`);
}

export interface SaveOptions {
	/** Write even if the file changed on disk since load(). */
	force?: boolean;
}

/**
 * Validates, then writes atomically. Refuses an invalid library, and refuses when the
 * file changed on disk since load() (for example, you clicked "accept" in Obsidian).
 * In that case: load again, apply again, save again.
 */
export function save(path: string, lib: Library, opts: SaveOptions = {}): { path: string; warnings: string[] } {
	const check = validate(lib);
	if (!check.ok) throw new Error(`Not saved: the library is not valid.\n- ${check.errors.slice(0, 20).join("\n- ")}`);
	const was = loaded.get(lib);
	if (!opts.force && was && was.path === path && fs.existsSync(path) && sha(readText(path)) !== was.hash) {
		throw new Error(`Not saved: ${path} changed on disk after load(). Load it again and repeat the change.`);
	}
	if (!opts.force && !was && fs.existsSync(path)) {
		throw new Error(`Not saved: ${path} exists and was not loaded from that path. Use { force: true } to replace it.`);
	}
	const text = stringify(lib);
	writeAtomic(path, text);
	loaded.set(lib, { path, hash: sha(text) });
	return { path, warnings: check.warnings };
}

export interface ImportResult {
	path: string;
	/** true = a library for this snapshot already existed and was not changed. */
	existing: boolean;
	check: ReturnType<typeof checkSnapshot>;
}

/** Sidebery snapshot -> new "<name>.tabs.json" next to it (or `out`). */
export function importSnapshot(snapshotPath: string, opts: { out?: string } = {}): ImportResult {
	const data: unknown = JSON.parse(readText(snapshotPath));
	const check = checkSnapshot(data);
	if (!check.ok || !isSnapshot(data)) throw new Error(`Cannot import ${snapshotPath}:\n- ${check.errors.join("\n- ")}`);
	const out = opts.out ?? `${base(snapshotPath, /\.json$/i)}.tabs.json`;
	if (fs.existsSync(out)) {
		const old: unknown = JSON.parse(readText(out));
		if (isLibrary(old) && old.source?.snapshot?.id === data.id) return { path: out, existing: true, check };
		throw new Error(`${out} exists and holds another snapshot. Give another { out } path.`);
	}
	const lib = fromSnapshot(data, { file: snapshotPath.split(/[\\/]/).pop() });
	save(out, lib);
	return { path: out, existing: false, check };
}

/** Library -> Sidebery snapshot file, with the tree and the folders as they are now. */
export function exportSnapshot(libPath: string, opts: { out?: string } = {}): { path: string } {
	const lib = load(libPath);
	const snap = toSnapshot(lib);
	const out = opts.out ?? `${base(libPath, /\.tabs\.json$/i)}.sidebery.json`;
	writeAtomic(out, JSON.stringify(snap));
	return { path: out };
}

/** Proposal notes: "<lib>.folders.md", "<lib>.folders-2.md", … (one per sort). ".categories" notes are from before folders. */
const NOTE = /\.(?:folders|categories)(?:-\d+)?\.md$/i;
/** Folder templates you keep: one note per template, in the proposal format. */
export const TEMPLATE_DIR = "sidebery/templates";

function noteStem(libPath: string, scope: string): string {
	const b = base(libPath, /\.tabs\.json$/i);
	return scope ? `${b}.${scope.replace(/\//g, ".")}.folders` : `${b}.folders`;
}

/** The path for a NEW proposal note of a library and scope: the first free number. */
export function proposalPath(libPath: string, scope = ""): string {
	const stem = noteStem(libPath, scope);
	if (!fs.existsSync(`${stem}.md`)) return `${stem}.md`;
	for (let n = 2; ; n++) if (!fs.existsSync(`${stem}-${n}.md`)) return `${stem}-${n}.md`;
}

/** The newest existing proposal note of a library and scope, or null. */
export function latestProposal(libPath: string, scope = ""): string | null {
	const stem = noteStem(libPath, scope);
	let best: string | null = fs.existsSync(`${stem}.md`) ? `${stem}.md` : null;
	for (let n = 2; fs.existsSync(`${stem}-${n}.md`); n++) best = `${stem}-${n}.md`;
	return best;
}

export interface Reference {
	path: string;
	/** "template" (in TEMPLATE_DIR) or "sort" (an approved proposal of an earlier sort). */
	kind: "template" | "sort";
	library?: string;
	scope: string;
	folders: Proposal["folders"];
}

/**
 * Folder lists to look at in step 1: your templates, and the approved proposals of
 * earlier sorts (any library in the vault). They are references only, not rules.
 */
export function references(vaultDir = "."): Reference[] {
	const out: Reference[] = [];
	const walk = (dir: string) => {
		for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
			if (e.name.startsWith(".") || e.name === "node_modules") continue;
			const full = nodePath.join(dir, e.name);
			if (e.isDirectory()) {
				walk(full);
				continue;
			}
			if (!e.isFile() || !e.name.toLowerCase().endsWith(".md")) continue;
			const rel = nodePath.relative(vaultDir, full).split(nodePath.sep).join("/");
			const template = rel.startsWith(TEMPLATE_DIR + "/");
			if (!template && !NOTE.test(e.name)) continue;
			const p = parseProposal(readText(full));
			if (!p.folders.length || (!template && p.status !== "approved")) continue;
			out.push({ path: rel, kind: template ? "template" : "sort", library: p.library, scope: p.scope, folders: p.folders });
		}
	};
	walk(vaultDir);
	return out.sort((a, b) => (a.kind === b.kind ? a.path.localeCompare(b.path) : a.kind === "template" ? -1 : 1));
}

/** Step 1: write the proposal note. Refuses to replace an existing note unless overwrite is set. */
export function writeProposal(path: string, proposal: Proposal, opts: { overwrite?: boolean } = {}): { path: string } {
	if (fs.existsSync(path) && !opts.overwrite) {
		throw new Error(`${path} exists (the user may have edited it). Use proposalPath() for a new note, or { overwrite: true } only if the user agrees.`);
	}
	writeAtomic(path, formatProposal(proposal));
	return { path };
}

/** Step 2: read the (approved) proposal note. Check it with checkProposal / applyProposal. */
export function readProposal(path: string): Proposal {
	return parseProposal(readText(path));
}
