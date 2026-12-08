// Tests for lib.cjs: import, round trip, validate, folders, version 1 upgrade, save, proposal.
// Run: npm test (builds first).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const lib = createRequire(import.meta.url)("../lib.cjs");

const SAMPLE = join(here, "..", "snapshot-2025.01.28-15.46.43.json");
// The newer snapshot and its library live in the vault root (not in this repo). Their tests skip if missing.
const NEW = join(here, "..", "..", "..", "..", "snapshot-2026.10.31-09.32.47.json");
const VAULT_LIB = join(here, "..", "..", "..", "..", "snapshot-2026.10.31-09.32.47.tabs.json");
const read = p => JSON.parse(readFileSync(p, "utf8"));
const tmp = () => mkdtempSync(join(tmpdir(), "sbt-"));
const roots = L => L.tabs.filter(t => !lib.isFolder(t) && t.parent === undefined);

for (const [name, path] of [["sample 2025", SAMPLE], ["snapshot 2026", NEW]]) {
	test(`round trip: ${name}`, { skip: !existsSync(path) && "snapshot not found" }, () => {
		const snap = read(path);
		const L = lib.parse(lib.stringify(lib.fromSnapshot(snap)));
		const check = lib.validate(L);
		assert.deepEqual(check.errors, []);
		assert.deepEqual(lib.toSnapshot(L), snap);
	});
}

test("import facts: snapshot 2026", { skip: !existsSync(NEW) && "snapshot not found" }, () => {
	const L = lib.fromSnapshot(read(NEW));
	assert.equal(L.tabs.length, 914);
	assert.deepEqual(L.source.layout, [5]);
	assert.equal(L.tabs.filter(t => t.sb?.folded).length, 169);
	assert.equal(L.tabs.filter(t => t.sb?.containerId).length, 198);
	assert.equal(L.tabs.filter(t => t.parent !== undefined).length, 749);
	assert.equal(L.categories, undefined);
	const names = lib.panelNames(L);
	assert.equal(L.tabs.filter(t => names.get(t.panel) === "game-dev").length, 162);
	assert.equal(lib.validate(L).ok, true);
});

test("one tab per line", () => {
	const S = read(SAMPLE);
	const text = lib.stringify(lib.fromSnapshot(S));
	const tabLines = text.split("\n").filter(l => /^\t\t\{"id":\d+,"title":/.test(l));
	assert.equal(tabLines.length, S.tabs.flat(2).length);
	assert.ok(text.indexOf('"tabs"') < text.indexOf('"source"'));
	assert.ok(!text.includes('"categories"'));
});

test("validate fix: dangling parent, bad flag, pointless flag, old fields", () => {
	const L = lib.fromSnapshot(read(SAMPLE));
	lib.addFolder(L, "news", { title: "News" });
	const [a, b, c] = roots(L);
	lib.move(L, c.id, "news");
	a.flag = { to: "nowhere", p: 70 };
	c.flag = { to: "news", p: 70 }; // points to its own folder
	const kid = L.tabs.find(t => t.parent !== undefined && !lib.isFolder(t));
	kid.parent = 99999;
	b.cat = "index";
	assert.equal(lib.validate(lib.clone(L)).ok, false);
	const after = lib.validate(L, { fix: true });
	assert.ok(after.fixed.length >= 4, after.fixed.join("\n"));
	assert.equal(lib.validate(L).ok, true);
	assert.equal(b.cat, undefined);
	assert.equal(kid.parent, undefined);
	assert.ok(L.tabs.every(t => !t.flag));
});

test("folders: make, move into, dissolve; paths come from titles", () => {
	const L = lib.fromSnapshot(read(SAMPLE));
	const base = lib.stats(L).folders.length;
	lib.addFolder(L, "news/politics", { title: "Politics", desc: "Politics." });
	const st = lib.stats(L);
	const fs = st.folders.slice(base).map(f => [f.path, f.name, f.depth, f.desc]);
	assert.deepEqual(fs, [["news", "news", 0, ""], ["news/politics", "Politics", 1, "Politics."]]);
	const t = roots(L)[0];
	lib.move(L, t.id, "news/politics");
	const tree = new lib.TabTree(L);
	assert.equal(tree.place(t), "news/politics");
	assert.equal(lib.stats(L).folders.find(f => f.path === "news").total, 1 + tree.descendants(t.id).length);
	lib.dissolve(L, L.tabs.find(x => x.title === "Politics").id);
	assert.equal(new lib.TabTree(L).place(t), "news");
	assert.equal(lib.validate(L).ok, true);
	assert.throws(() => lib.addFolder(L, "Bad Id"), /valid folder path/);
	assert.throws(() => lib.addFolder(L, "x", { title: "Other" }), /folder id/);
	assert.equal(lib.slug("Game dev & Art!"), "game-dev-art");
});

test("version 1: categories become folders on load", () => {
	const L = lib.fromSnapshot(read(SAMPLE));
	const v1 = JSON.parse(lib.stringify(L));
	v1.version = 1;
	v1.categories = [
		{ id: "index", desc: "Not sorted." },
		{ id: "game-dev", name: "Game dev", desc: "Making games." },
		{ id: "game-dev/index", desc: "" },
		{ id: "game-dev/code", name: "Code", desc: "Code." },
	];
	const r = v1.tabs.filter(t => t.parent === undefined && !lib.isGroupTab(t.url));
	for (const t of v1.tabs) t.cat = "index";
	r[0].cat = "game-dev/code";
	r[0].confirmed = true;
	r[1].cat = "game-dev/index";
	r[2].flag = { to: "game-dev/code", p: 70 };
	r[3].confirmed = true; // in the index: no meaning now
	const U = lib.parse(JSON.stringify(v1));
	assert.equal(U.version, 2);
	assert.equal(U.categories, undefined);
	const tree = new lib.TabTree(U);
	const get = t => U.tabs.find(x => x.id === t.id);
	assert.equal(tree.place(get(r[0])), "game-dev/code");
	assert.equal(tree.place(get(r[1])), "game-dev");
	assert.equal(get(r[0]).confirmed, true);
	assert.equal(get(r[3]).confirmed, undefined);
	assert.equal(get(r[2]).flag.to, "game-dev/code");
	const st = lib.stats(U);
	assert.equal(st.folders.find(f => f.path === "game-dev").name, "Game dev");
	assert.equal(st.folders.find(f => f.path === "game-dev").desc, "Making games.");
	// The tabs under a moved tab move with it.
	assert.equal(st.folders.find(f => f.path === "game-dev/code").total, 1 + new lib.TabTree(L).descendants(r[0].id).length);
	assert.equal(lib.validate(U).ok, true);
});

test("vault library: the old file converts cleanly", { skip: !existsSync(VAULT_LIB) && "library not found" }, () => {
	const text = readFileSync(VAULT_LIB, "utf8");
	const L = lib.parse(text);
	assert.equal(L.version, 2);
	assert.deepEqual(lib.validate(L).errors, []);
	assert.equal(L.tabs.length, JSON.parse(text).tabs.length);
});

test("files: import, save refuses after an outside change, export", () => {
	const dir = tmp();
	const snapPath = join(dir, "snap.json");
	writeFileSync(snapPath, readFileSync(SAMPLE));
	const r = lib.importSnapshot(snapPath);
	assert.equal(r.existing, false);
	assert.ok(r.path.endsWith("snap.tabs.json"));
	assert.equal(lib.importSnapshot(snapPath).existing, true);

	const L = lib.load(r.path);
	writeFileSync(r.path, readFileSync(r.path, "utf8") + "\n");
	assert.throws(() => lib.save(r.path, L), /changed on disk/);
	const L2 = lib.load(r.path);
	lib.addFolder(L2, "news", { title: "News" });
	lib.save(r.path, L2);
	assert.ok(lib.stats(lib.load(r.path)).folders.some(f => f.path === "news"));

	const out = lib.exportSnapshot(r.path);
	assert.ok(out.path.endsWith("snap.sidebery.json"));
	const all = read(out.path).tabs.flat(2);
	assert.equal(all.length, read(SAMPLE).tabs.flat(2).length + 1, "the new folder is a group tab");
	assert.ok(all.some(t => lib.isGroupTab(t.url) && t.title === "News"));
});

test("proposal: write, edit by hand, approve, fresh sort, numbered notes, references", () => {
	const dir = tmp();
	const snapPath = join(dir, "snap.json");
	writeFileSync(snapPath, readFileSync(SAMPLE));
	const { path } = lib.importSnapshot(snapPath);
	const L = lib.load(path);
	lib.addFolder(L, "old", { title: "old", desc: "From an earlier sort." });
	const first = roots(L)[0];
	lib.move(L, first.id, "old");
	lib.save(path, L);

	const notePath = lib.proposalPath(path);
	assert.ok(notePath.endsWith("snap.folders.md"));
	assert.equal(lib.latestProposal(path), null);
	lib.writeProposal(notePath, {
		status: "proposed",
		library: "snap.tabs.json",
		scope: "",
		folders: [
			{ id: "game-dev", name: "Game dev", kind: "topic", desc: "Making games.", count: 12, examples: ["Godot unit testing"] },
			{ id: "game-dev/code", name: "Code", kind: "topic", desc: "Code." },
			{ id: "news", name: "News", kind: "form", desc: "Journalism." },
			{ id: "misc", name: "Misc", kind: "", desc: "x" },
		],
		rejected: [{ name: "reddit", why: "origin, not topic" }],
	});
	assert.throws(() => lib.writeProposal(notePath, { status: "proposed", scope: "", folders: [] }), /exists/);
	assert.equal(lib.latestProposal(path), notePath);
	assert.ok(lib.proposalPath(path).endsWith("snap.folders-2.md"), "the next sort gets a new note");

	let text = readFileSync(notePath, "utf8");
	assert.match(text, /## Folders/);
	const L1 = lib.load(path);
	assert.equal(lib.applyProposal(L1, lib.readProposal(notePath)).ok, false);
	assert.deepEqual(lib.references(dir), []);
	// The user deletes "misc", rewrites a desc, approves.
	text = text
		.replace(/^.*`misc`.*\n/m, "")
		.replace("| News | form | Journalism.", "| News | form | Journalism and news talk.")
		.replace("status: proposed", "status: approved");
	writeFileSync(notePath, text);
	const p = lib.readProposal(notePath);
	assert.equal(p.status, "approved");
	assert.deepEqual(p.folders.map(c => c.id), ["game-dev", "game-dev/code", "news"]);
	const before = lib.stats(L1).folders.map(f => f.path).filter(x => x !== "old");
	const res = lib.applyProposal(L1, p);
	assert.equal(res.ok, true, res.errors.join("\n"));
	const after = lib.stats(L1).folders;
	assert.ok(!after.some(f => f.path === "old"), "old is removed");
	assert.deepEqual(after.map(f => f.path).filter(x => !before.includes(x)), ["game-dev", "game-dev/code", "news"]);
	assert.equal(after.find(f => f.path === "news").desc, "Journalism and news talk.");
	const t0 = L1.tabs.find(t => t.id === first.id);
	assert.equal(new lib.TabTree(L1).place(t0), "");
	assert.equal(t0.confirmed, undefined);
	assert.equal(lib.validate(L1).ok, true);

	// References: the approved note, an old ".categories" note, and a template.
	writeFileSync(join(dir, "older.categories.md"), "---\nstatus: approved\nscope: \"\"\n---\n## Categories\n\n- `reading` | Reading | topic | Books.\n");
	mkdirSync(join(dir, "sidebery", "templates"), { recursive: true });
	writeFileSync(join(dir, "sidebery", "templates", "basic.md"), "## Folders\n\n- `work` | Work | topic | Work things.\n");
	writeFileSync(join(dir, "sidebery", "templates", "empty.md"), "Nothing here.\n");
	const refs = lib.references(dir);
	assert.deepEqual(refs.map(r => `${r.kind} ${r.path}`).sort(), ["sort older.categories.md", "sort snap.folders.md", "template sidebery/templates/basic.md"]);
	assert.equal(refs.find(r => r.path === "snap.folders.md").folders.length, 3);
});
