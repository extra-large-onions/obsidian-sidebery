// Tests for lib.diff: pairing, moved (from → to), changed, folders.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const lib = createRequire(import.meta.url)("../lib.cjs");

const tab = (id, title, extra = {}) => ({ id, title, url: `https://${title}/`, win: 0, grp: 0, sb: { uid: `u${id}` }, ...extra });
const folder = (id, title, extra = {}) => ({ id, title, url: `moz-extension://x/sidebery/group.html#${title}`, win: 0, grp: 0, sb: { uid: `u${id}` }, ...extra });
const library = tabs => lib.parse(JSON.stringify({ format: "sidebery-tabs", version: 2, tabs, source: { layout: [1], snapshot: {} } }));

test("diff: moved with from/to, children not listed, flags and tags changed, folders added", () => {
	const A = library([tab(0, "a"), tab(1, "a1", { parent: 0 }), tab(2, "b")]);
	const B = library([
		folder(5, "Math"),
		tab(0, "a", { parent: 5 }),
		tab(1, "a1", { parent: 0, flag: { to: "news", p: 60 } }),
		tab(2, "b", { sb: { uid: "u2", tags: ["x"] } }),
		tab(3, "new"),
	]);
	const d = lib.diff(A, B);
	assert.deepEqual(d.counts, { added: 2, removed: 0, moved: 1, changed: 2 });
	const m = d.items.find(i => i.kind === "moved");
	assert.equal(m.title, "a");
	assert.equal(m.from, "/");
	assert.equal(m.to, "math");
	assert.deepEqual(d.folders, { added: ["math"], removed: [] });
	const ch = d.items.filter(i => i.kind === "changed").map(i => i.changes.map(c => `${c.field}:${c.to}`).join());
	assert.deepEqual(ch.sort(), ["flag:news 60%", "tags:x"]);
	assert.match(lib.diffText(d), /^2 added, 0 removed, 1 moved, 2 changed, 0 same/);
});

test("diff: a renamed folder is a change, its tabs did not move; no uids pairs by URL", () => {
	const A = library([folder(0, "Mathe"), tab(1, "a", { parent: 0 })]);
	const B = library([folder(0, "Math"), tab(1, "a", { parent: 0 })]);
	const d = lib.diff(A, B);
	assert.deepEqual(d.counts, { added: 0, removed: 0, moved: 0, changed: 1 });
	const strip = L => library(L.tabs.map(t => ({ ...t, sb: {} })));
	const e = lib.diff(strip(A), strip(B));
	assert.equal(e.counts.moved, 1); // the folder is new (paired by path), so "a" moved into it
	assert.deepEqual(lib.diff(A, A).counts, { added: 0, removed: 0, moved: 0, changed: 0 });
});
