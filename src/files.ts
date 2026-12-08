// Library files through the Obsidian vault API (the plugin side of src/lib.ts).

import { App, normalizePath, TFile } from "obsidian";
import { checkSnapshot, isSnapshot } from "./core/sidebery";
import { fromSnapshot, isLibrary, Library, parse, stringify, toSnapshot, validate } from "./core/library";

export const LIB_EXT = ".tabs.json";

export function isLibraryPath(path: string): boolean {
	return path.toLowerCase().endsWith(LIB_EXT);
}

export function libraryFiles(app: App): TFile[] {
	return app.vault.getFiles().filter(f => isLibraryPath(f.path)).sort((a, b) => b.stat.mtime - a.stat.mtime);
}

/** JSON files that look like Sidebery snapshots (cheap name check; the content is checked on import). */
export function snapshotCandidates(app: App): TFile[] {
	return app.vault.getFiles()
		.filter(f => f.extension === "json" && !isLibraryPath(f.path) && !f.path.startsWith(app.vault.configDir + "/"))
		.sort((a, b) => b.stat.mtime - a.stat.mtime);
}

export type Opened = { kind: "library"; file: TFile } | { kind: "error"; message: string };

/**
 * Text of a dropped or picked JSON file -> the library file to open.
 * A library opens as it is. A snapshot is imported to "<name>.tabs.json" (once; an
 * existing library for the same snapshot is reused).
 */
export async function openText(app: App, text: string, name: string, folder: string): Promise<Opened> {
	let data: unknown;
	try {
		data = JSON.parse(text.replace(/^﻿/, ""));
	} catch {
		return { kind: "error", message: `${name} is not valid JSON.` };
	}
	if (isLibrary(data)) {
		// A library from outside the vault: copy it in.
		const path = await freePath(app, folder, name.replace(/(\.tabs)?\.json$/i, ""), LIB_EXT, () => false);
		return { kind: "library", file: await app.vault.create(path, text) };
	}
	return importData(app, data, name, folder);
}

export async function openFile(app: App, file: TFile): Promise<Opened> {
	if (isLibraryPath(file.path)) return { kind: "library", file };
	const text = await app.vault.read(file);
	let data: unknown;
	try {
		data = JSON.parse(text.replace(/^﻿/, ""));
	} catch {
		return { kind: "error", message: `${file.name} is not valid JSON.` };
	}
	if (isLibrary(data)) return { kind: "library", file };
	return importData(app, data, file.name, file.parent?.path ?? "");
}

async function importData(app: App, data: unknown, name: string, folder: string): Promise<Opened> {
	const check = checkSnapshot(data);
	if (!check.ok || !isSnapshot(data)) {
		return { kind: "error", message: `${name} is not a Sidebery snapshot:\n${check.errors.join("\n")}` };
	}
	const stem = name.replace(/\.json$/i, "");
	const snapId = data.id;
	let reuse: TFile | null = null;
	const path = await freePath(app, folder, stem, LIB_EXT, async f => {
		const old: unknown = JSON.parse(await app.vault.read(f));
		if (isLibrary(old) && old.source?.snapshot?.id === snapId) {
			reuse = f;
			return true;
		}
		return false;
	});
	if (reuse) return { kind: "library", file: reuse };
	const lib = fromSnapshot(data, { file: name });
	validate(lib, { fix: true });
	return { kind: "library", file: await app.vault.create(path, stringify(lib)) };
}

/** First free "<folder>/<stem><ext>", "<stem> 2<ext>", … `same` = true stops at an existing file that can be reused. */
async function freePath(app: App, folder: string, stem: string, ext: string, same: (f: TFile) => boolean | Promise<boolean>): Promise<string> {
	if (folder && !app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
	for (let n = 1; ; n++) {
		const path = normalizePath(`${folder ? folder + "/" : ""}${stem}${n > 1 ? " " + n : ""}${ext}`);
		const f = app.vault.getAbstractFileByPath(path);
		if (!f) return path;
		if (f instanceof TFile && (await same(f))) return path;
	}
}

export async function readLibrary(app: App, file: TFile): Promise<{ lib: Library; text: string }> {
	const text = await app.vault.read(file);
	return { lib: parse(text), text };
}

/**
 * Change the library on disk: read the current text, apply `fn`, validate, write.
 * Reading first means a change by the agent is never lost. Returns the new text.
 */
export async function updateLibrary(app: App, file: TFile, fn: (lib: Library) => void): Promise<string> {
	let out = "";
	await app.vault.process(file, text => {
		const lib = parse(text);
		fn(lib);
		const check = validate(lib);
		if (!check.ok) throw new Error(`Not saved: ${check.errors.slice(0, 5).join("; ")}`);
		out = stringify(lib);
		return out;
	});
	return out;
}

/** Writes "<name>.sidebery.json" next to the library. Replaces an old export. */
export async function exportLibrary(app: App, file: TFile, lib: Library): Promise<string> {
	const snap = toSnapshot(lib);
	const path = file.path.replace(/\.tabs\.json$/i, "") + ".sidebery.json";
	const text = JSON.stringify(snap);
	const old = app.vault.getAbstractFileByPath(path);
	if (old instanceof TFile) await app.vault.modify(old, text);
	else await app.vault.create(path, text);
	return path;
}
