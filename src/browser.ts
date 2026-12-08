// The live browser, through the Tree Tabs bridge (a Firefox extension with a local
// native-messaging host). The bridge listens on 127.0.0.1 and needs the token in
// ~/.treetabs/token. Desktop only.

import { App, normalizePath, Platform, requestUrl, TFile } from "obsidian";
import { LIB_EXT } from "./files";
import { parse, stringify, validate, type Library } from "./core/library";

interface BridgeInfo {
	port: number;
	pid: number;
	started: number;
}

/** Node modules, loaded only on desktop. */
function node(): { fs: typeof import("fs"); os: typeof import("os"); path: typeof import("path") } {
	if (!Platform.isDesktopApp) throw new Error("The browser bridge works only in the desktop app.");
	/* eslint-disable @typescript-eslint/no-require-imports, import/no-nodejs-modules, no-undef -- desktop only: the token is a file outside the vault */
	return {
		fs: require("fs") as typeof import("fs"),
		os: require("os") as typeof import("os"),
		path: require("path") as typeof import("path"),
	};
	/* eslint-enable @typescript-eslint/no-require-imports, import/no-nodejs-modules, no-undef */
}

function home(): string {
	const { os, path } = node();
	// eslint-disable-next-line no-undef -- Node global, desktop only
	return process.env.TREETABS_HOME || path.join(os.homedir(), ".treetabs");
}

function token(): string {
	const { fs, path } = node();
	try {
		return fs.readFileSync(path.join(home(), "token"), "utf8").trim();
	} catch {
		throw new Error("No bridge token. Install the Tree Tabs bridge (npm run bridge:install in tree-tabs) and open Firefox.");
	}
}

/** Ports of the running bridges, newest first; 7457 when none is listed. */
function ports(): number[] {
	const { fs, path } = node();
	const dir = path.join(home(), "bridges");
	const out: BridgeInfo[] = [];
	try {
		for (const f of fs.readdirSync(dir)) {
			if (!f.endsWith(".json")) continue;
			try {
				out.push(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as BridgeInfo);
			} catch { /* being written */ }
		}
	} catch { /* no dir */ }
	const list = out.sort((a, b) => b.started - a.started).map(b => b.port);
	return list.length ? [...new Set(list)] : [7457];
}

export async function rpc<T = unknown>(req: Record<string, unknown>): Promise<T> {
	const tok = token();
	let last: unknown;
	for (const port of ports()) {
		try {
			const r = await requestUrl({
				url: `http://127.0.0.1:${port}/rpc`,
				method: "POST",
				contentType: "application/json",
				headers: { Authorization: `Bearer ${tok}` },
				body: JSON.stringify(req),
				throw: false,
			});
			const data = r.json as { result?: T; error?: string };
			if (r.status === 200 && !data.error) return data.result as T;
			last = new Error(data.error ?? `HTTP ${r.status}`);
			if (r.status !== 502 && r.status !== 503) throw last;
		} catch (err) {
			last = err;
		}
	}
	throw last instanceof Error ? new Error(`Browser bridge: ${last.message}`) : new Error("Browser bridge not reachable. Is Firefox with Tree Tabs running?");
}

const stamp = (t: number) => {
	const d = new Date(t);
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())}-${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
};

/** Save the open tabs as a snapshot in the browser and write them here as a library. */
export async function pullFromBrowser(app: App, folder: string): Promise<TFile> {
	const name = `browser-${stamp(Date.now())}`;
	const r = await rpc<{ id: string; library: unknown }>({ op: "pullLibrary", file: `${name}${LIB_EXT}` });
	if (folder && !app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
	const path = normalizePath(`${folder ? folder + "/" : ""}${name}${LIB_EXT}`);
	const lib = r.library as Library;
	validate(lib, { fix: true });
	return app.vault.create(path, stringify(lib));
}

export interface PushResult {
	info: { id: string; tabs: number };
	arranged?: { matched: number; opened: number; missing: number; extra: number };
	updated?: number;
	warnings: string[];
}

/**
 * Send a library to the browser. It is stored there as a new snapshot. With `arrange`, the
 * open tabs take its tree, folders and fields (nothing is closed); else only the fields
 * (name, tags, note) are copied to the open tabs that match.
 */
export async function pushToBrowser(app: App, file: TFile, opts: { arrange: boolean; openMissing?: boolean }): Promise<PushResult> {
	// parse() converts an old (version 1) file, so the browser always gets folders.
	const lib = parse(await app.vault.read(file));
	validate(lib, { fix: true });
	const text = stringify(lib);
	return rpc<PushResult>({ op: "pushLibrary", text, file: file.name, arrange: opts.arrange, openMissing: !!opts.openMissing });
}
