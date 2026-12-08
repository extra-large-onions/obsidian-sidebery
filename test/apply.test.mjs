// Tests for apply() and applyProposal(): sorting into folders (group tabs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const lib = createRequire(import.meta.url)("../lib.cjs");

const G = "moz-extension://395905bc-a3aa-4797-a6fc-8ba33c8525ff/sidebery/group.html#";

// Panels "Tabs" and "game-dev".
// ids: 0-3 solo, 4 tree root, 5 child of 4, 6 grandchild, 7 group tab "Old stuff", 8 in it, 9-10 solo (panel game-dev)
function fixture() {
	const t = (url, title, lvl, panelId = "P1") => ({ url, title, panelId, ...(lvl ? { lvl } : {}) });
	const snap = {
		id: "s1",
		time: 1,
		containers: {},
		sidebar: {
			panels: {
				P1: { type: 2, id: "P1", name: "Tabs" },
				P2: { type: 2, id: "P2", name: "game-dev" },
			},
			nav: ["P1", "P2", "add_tp"],
		},
		tabs: [[
			[
				t("https://a/0", "solo 0"),
				t("https://a/1", "solo 1"),
				t("https://a/2", "solo 2"),
				t("https://a/3", "solo 3"),
				t("https://a/4", "tree root 4"),
				t("https://a/5", "child 5", 1),
				t("https://a/6", "grandchild 6", 2),
				t(G + "Old stuff", "Old stuff"),
				t("https://a/8", "in folder 8", 1),
			],
			[
				t("https://b/9", "dev 9", 0, "P2"),
				t("https://b/10", "dev 10", 0, "P2"),
			],
		]],
	};
	const L = lib.fromSnapshot(snap);
	lib.addFolder(L, "news", { title: "News", desc: "News." });
	return L;
}
const tab = (L, id) => L.tabs.find(t => t.id === id);
const place = (L, id) => new lib.TabTree(L).place(tab(L, id));
const TOP = [0, 1, 2, 3, 4, 9, 10]; // unit roots at the top level

test("import: group tabs are folders; the tree is kept; no categories", () => {
	const L = fixture();
	assert.equal(L.version, 2);
	assert.equal(L.categories, undefined);
	assert.ok(L.tabs.every(t => t.cat === undefined));
	assert.deepEqual(lib.stats(L).folders.map(f => f.path), ["old-stuff", "news"]);
	assert.equal(place(L, 8), "old-stuff");
	assert.equal(place(L, 6), "");
	assert.equal(tab(L, 9).panel, "P2");
	assert.equal(lib.validate(L).ok, true);
});

test("solo tabs: move >= 80, flag 50-79, nothing below 50, the scope = not sure", () => {
	const L = fixture();
	const r = lib.apply(L, [
		{ id: 0, folder: "news", p: 85 },
		{ id: 1, folder: "news", p: 70, why: "maybe" },
		{ id: 2, folder: "news", p: 40 },
		{ id: 3, folder: "", p: 0 },
		...[4, 9, 10].map(id => ({ id, folder: "", p: 0 })),
	]);
	assert.equal(r.ok, true, r.errors.join("\n"));
	assert.equal(place(L, 0), "news");
	assert.equal(tab(L, 0).parent, L.tabs.find(t => t.title === "News").id);
	assert.equal(place(L, 1), "");
	assert.deepEqual(tab(L, 1).flag, { to: "news", p: 70, why: "maybe" });
	assert.equal(tab(L, 2).flag, undefined);
	assert.equal(r.moved, 1);
	assert.equal(r.flagged, 1);
	assert.equal(r.left, 5);
	assert.deepEqual(r.missing, []);
	assert.equal(lib.validate(L).ok, true);
});

test("trees move as one unit only at >= 90; children are flagged, never split off", () => {
	const L = fixture();
	let r = lib.apply(L, [{ id: 4, folder: "news", p: 85 }]);
	assert.equal(place(L, 4), "");
	assert.equal(tab(L, 4).flag.to, "news");
	r = lib.apply(L, [{ id: 4, folder: "news", p: 95 }, { id: 6, folder: "old-stuff", p: 90 }]);
	assert.equal(r.moved, 3);
	for (const id of [4, 5, 6]) assert.equal(place(L, id), "news");
	assert.equal(tab(L, 5).parent, 4);
	assert.equal(tab(L, 6).parent, 5);
	assert.equal(tab(L, 6).flag.to, "old-stuff");
	assert.equal(lib.validate(L).ok, true);
});

test("a tab in a folder is its own unit; tabs in folders are flag-only on a re-check", () => {
	const L = fixture();
	const r = lib.apply(L, [{ id: 8, folder: "news", p: 99 }, { id: 9, folder: "old-stuff", p: 50 }]);
	assert.equal(r.ok, true);
	assert.equal(place(L, 8), "old-stuff", "not at the scope's level: flag only");
	assert.equal(tab(L, 8).flag.to, "news");
	assert.equal(tab(L, 9).flag.to, "old-stuff");
	// Agreement clears an old flag.
	lib.apply(L, [{ id: 8, folder: "old-stuff", p: 90 }]);
	assert.equal(tab(L, 8).flag, undefined);
});

test("folders are not sorted; all or nothing on errors", () => {
	const L = fixture();
	const before = lib.stringify(L);
	const r = lib.apply(L, [
		{ id: 0, folder: "news", p: 90 },
		{ id: 7, folder: "news", p: 90 },
		{ id: 99, folder: "news", p: 90 },
		{ id: 1, folder: "nowhere", p: 90 },
		{ id: 2, cat: "news", p: 90 },
		{ id: 3, folder: "news", p: 101 },
	]);
	assert.equal(r.ok, false);
	assert.equal(r.errors.length, 5, r.errors.join("\n"));
	assert.ok(r.errors.some(e => /is a folder/.test(e)));
	assert.ok(r.errors.some(e => /"cat" is gone/.test(e)));
	assert.equal(lib.stringify(L), before);
});

test("missing and confirmed", () => {
	const L = fixture();
	let r = lib.apply(L, [{ id: 0, folder: "", p: 0 }]);
	assert.deepEqual(r.missing.sort((a, b) => a - b), TOP.filter(id => id !== 0));
	lib.move(L, 1, "news");
	assert.equal(tab(L, 1).confirmed, true);
	r = lib.apply(L, [{ id: 1, folder: "old-stuff", p: 99 }]);
	assert.deepEqual(r.skipped, [{ id: 1, reason: "confirmed" }]);
	assert.equal(place(L, 1), "news");
});

test("fresh sort: applyProposal makes the folders, removes the others, lifts the units", () => {
	const L = fixture();
	lib.move(L, 0, "news");
	tab(L, 2).flag = { to: "news", p: 60 };
	const p = {
		status: "approved",
		scope: "",
		folders: [
			{ id: "game-dev", name: "Game dev", desc: "Making games." },
			{ id: "game-dev/code", name: "Code", desc: "Code." },
			{ id: "news", name: "Press", desc: "Journalism." },
		],
	};
	assert.equal(lib.checkProposal(L, p).ok, false, "Press does not give the id news");
	p.folders[2].id = "press";
	const res = lib.applyProposal(L, p);
	assert.equal(res.ok, true, res.errors.join("\n"));
	const st = lib.stats(L);
	assert.deepEqual(st.folders.map(f => f.path), ["game-dev", "game-dev/code", "press"]);
	assert.equal(st.folders[0].name, "Game dev");
	assert.equal(st.folders[0].desc, "Making games.");
	for (const id of [0, 8]) assert.equal(place(L, id), "", `unit ${id} lifted to the top level`);
	assert.equal(tab(L, 0).confirmed, undefined);
	assert.equal(tab(L, 2).flag, undefined);
	assert.equal(L.tabs.filter(t => lib.isFolder(t)).length, 3);
	assert.equal(lib.validate(L).ok, true);

	const r = lib.apply(L, [
		{ id: 9, folder: "game-dev/code", p: 95 },
		{ id: 10, folder: "game-dev", p: 95 },
		...[0, 1, 2, 3, 4, 8].map(id => ({ id, folder: "", p: 0 })),
	]);
	assert.equal(r.ok, true, r.errors.join("\n"));
	assert.deepEqual(r.missing, []);
	assert.equal(place(L, 9), "game-dev", "one level per run: game-dev/code becomes game-dev");
	assert.equal(place(L, 10), "game-dev");
});

test("lower scope: sorts only inside game-dev", () => {
	const L = fixture();
	lib.addFolder(L, "game-dev", { title: "Game dev" });
	lib.move(L, 9, "game-dev");
	lib.move(L, 10, "game-dev");
	const res = lib.applyProposal(L, { status: "approved", scope: "game-dev", folders: [{ id: "game-dev/code", name: "Code" }, { id: "game-dev/art", name: "Art" }] });
	assert.equal(res.ok, true, res.errors.join("\n"));
	assert.equal(tab(L, 9).confirmed, undefined);
	const r = lib.apply(L, [
		{ id: 9, folder: "game-dev/code", p: 90 },
		{ id: 10, folder: "game-dev", p: 0 },
		{ id: 0, folder: "game-dev/art", p: 90 },
	], { scope: "game-dev" });
	assert.equal(r.ok, true, r.errors.join("\n"));
	assert.equal(place(L, 9), "game-dev/code");
	assert.equal(place(L, 10), "game-dev");
	assert.equal(place(L, 0), "");
	assert.deepEqual(r.skipped, [{ id: 0, reason: 'not in scope "game-dev"' }]);
	assert.deepEqual(r.missing, []);
	assert.deepEqual(lib.stats(L).folders.map(f => f.path), ["old-stuff", "news", "game-dev", "game-dev/code", "game-dev/art"]);
});

test("viewer actions: accept, dismiss, move to the top level", () => {
	const L = fixture();
	tab(L, 1).flag = { to: "news", p: 70 };
	lib.acceptFlag(L, 1);
	assert.equal(place(L, 1), "news");
	assert.equal(tab(L, 1).confirmed, true);
	tab(L, 8).flag = { to: "news", p: 70 };
	lib.dismissFlag(L, 8);
	assert.equal(place(L, 8), "old-stuff");
	assert.equal(tab(L, 8).confirmed, true);
	lib.move(L, 4, "news");
	assert.deepEqual([4, 5, 6].map(id => place(L, id)), ["news", "news", "news"]);
	lib.move(L, 4, "");
	assert.equal(place(L, 4), "");
	assert.equal(tab(L, 4).confirmed, undefined);
	assert.throws(() => lib.move(L, 0, "nowhere"), /does not exist/);
	assert.equal(lib.validate(L).ok, true);
});

test("rows and rowsText for reading", () => {
	const L = fixture();
	const rows = lib.rows(L);
	assert.equal(rows.find(r => r.id === 7).shape, "folder");
	assert.equal(rows.find(r => r.id === 4).shape, "tree");
	assert.equal(rows.find(r => r.id === 5).shape, "child");
	assert.equal(rows.find(r => r.id === 8).shape, "solo");
	assert.equal(rows.find(r => r.id === 8).folder, "old-stuff");
	assert.deepEqual(lib.rows(L, { at: "old-stuff" }).map(r => r.id), [8]);
	assert.deepEqual(lib.rows(L, { under: "old-stuff" }).map(r => r.id), [7, 8]);
	const text = lib.rowsText(rows);
	assert.match(text, /^0\tsolo\tsolo 0\ta\tTabs\t\/$/m);
	assert.match(text, /\[folder\] Old stuff/);
	assert.match(text, /^9\tsolo\tdev 9\tb\tgame-dev\t\/$/m);
});
