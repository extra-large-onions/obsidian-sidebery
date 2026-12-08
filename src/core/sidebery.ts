// The Sidebery snapshot format, as Sidebery 5 exports it.
// Reference sample: snapshot-2025.01.28-15.46.43.json (in this repo).
//
//   {
//     id, time,                       snapshot id and epoch ms
//     containers: { [id]: Container } Firefox containers
//     sidebar: { panels: { [id]: Panel }, nav: [panel ids and buttons] }
//     tabs: Tab[][][]                 window -> group -> tabs, in sidebar order
//   }
//
// A tab is { url, title, panelId?, lvl? }. lvl is the depth in Sidebery's tab tree
// (missing = 0). The tree is implied by order: a tab's parent is the closest earlier
// tab with a smaller lvl. In the sample every group holds one panel's tabs.

export interface SbTab {
	url: string;
	title: string;
	panelId?: string;
	lvl?: number;
	[key: string]: unknown;
}

export interface SbPanel {
	type?: number;
	id: string;
	name?: string;
	[key: string]: unknown;
}

export interface SbContainer {
	id?: string;
	name?: string;
	color?: string;
	[key: string]: unknown;
}

export interface SbSidebar {
	panels?: Record<string, SbPanel>;
	nav?: string[];
	[key: string]: unknown;
}

export interface SbSnapshot {
	id?: string;
	time: number;
	containers?: Record<string, SbContainer>;
	sidebar?: SbSidebar;
	tabs: SbTab[][][];
	[key: string]: unknown;
}

/** Sidebery panel type for tab panels (the sample's "Tabs" panel). */
export const PANEL_TYPE_TABS = 2;

// Keys seen in the 2025-01 sample. Anything else is reported as a format change.
const SAMPLE_KEYS = {
	snapshot: ["id", "time", "containers", "sidebar", "tabs"],
	tab: ["url", "title", "panelId", "lvl"],
	sidebar: ["panels", "nav"],
	panel: [
		"type", "id", "name", "color", "iconSVG", "iconIMGSrc", "iconIMG", "lockedPanel",
		"skipOnSwitching", "noEmpty", "newTabCtx", "dropTabCtx", "moveRules", "moveExcludedTo",
		"bookmarksFolderId", "newTabBtns", "srcPanelConfig",
	],
	container: [
		"id", "cookieStoreId", "name", "icon", "color", "colorCode", "proxified", "proxy",
		"reopenRulesActive", "reopenRules", "userAgentActive", "userAgent",
	],
};

export function isObj(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Loose test: enough structure to import. Use checkSnapshot for the details. */
export function isSnapshot(data: unknown): data is SbSnapshot {
	if (!isObj(data) || typeof data.time !== "number" || !Array.isArray(data.tabs)) return false;
	return data.tabs.every(w => Array.isArray(w) && w.every(g => Array.isArray(g) && g.every(isObj)));
}

export interface SnapshotCheck {
	/** false = this cannot be imported. */
	ok: boolean;
	/** Problems that block the import. */
	errors: string[];
	/** Differences from the 2025-01 sample format. All data is still kept. */
	changes: string[];
	/** Facts about the structure, e.g. how groups map to panels. */
	notes: string[];
	stats: { windows: number; groups: number; tabs: number; panels: number; containers: number };
}

/** Checks a parsed snapshot and reports how it differs from the sample format. */
export function checkSnapshot(data: unknown): SnapshotCheck {
	const errors: string[] = [];
	const changes: string[] = [];
	const notes: string[] = [];
	const stats = { windows: 0, groups: 0, tabs: 0, panels: 0, containers: 0 };
	const result = (): SnapshotCheck => ({ ok: errors.length === 0, errors, changes, notes, stats });

	if (!isObj(data)) {
		errors.push("The file is not a JSON object.");
		return result();
	}
	if (typeof data.time !== "number") errors.push('"time" is missing or not a number.');
	if (!Array.isArray(data.tabs)) {
		errors.push('"tabs" is missing or not an array.');
		return result();
	}
	newKeys("snapshot", data, SAMPLE_KEYS.snapshot, changes);

	const sidebar = isObj(data.sidebar) ? data.sidebar : null;
	const panels = sidebar && isObj(sidebar.panels) ? sidebar.panels : {};
	if (sidebar) newKeys("sidebar", sidebar, SAMPLE_KEYS.sidebar, changes);
	else changes.push('"sidebar" is missing.');
	stats.panels = Object.keys(panels).length;
	const panelKeys = new Map<string, number>();
	for (const p of Object.values(panels)) if (isObj(p)) countNew(p, SAMPLE_KEYS.panel, panelKeys);
	report("panel", panelKeys, changes);

	const containers = isObj(data.containers) ? data.containers : {};
	stats.containers = Object.keys(containers).length;
	const ctrKeys = new Map<string, number>();
	for (const c of Object.values(containers)) if (isObj(c)) countNew(c, SAMPLE_KEYS.container, ctrKeys);
	report("container", ctrKeys, changes);

	const tabKeys = new Map<string, number>();
	const unknownPanels = new Set<string>();
	let mixedGroups = 0;
	let sharedPanels = 0;
	let lvlJumps = 0;

	data.tabs.forEach((win, w) => {
		if (!Array.isArray(win)) {
			errors.push(`tabs[${w}] is not an array (expected window -> group -> tabs).`);
			return;
		}
		stats.windows++;
		const panelsInWindow = new Map<string, number>();
		win.forEach((group, g) => {
			if (!Array.isArray(group)) {
				errors.push(`tabs[${w}][${g}] is not an array (expected window -> group -> tabs).`);
				return;
			}
			stats.groups++;
			const groupPanels = new Set<string>();
			let prevLvl = -1;
			group.forEach((tab, i) => {
				const at = `tabs[${w}][${g}][${i}]`;
				if (!isObj(tab)) {
					errors.push(`${at} is not an object.`);
					return;
				}
				stats.tabs++;
				if (typeof tab.url !== "string") errors.push(`${at}.url is not a string.`);
				if (typeof tab.title !== "string") errors.push(`${at}.title is not a string.`);
				const lvl = tab.lvl ?? 0;
				if (typeof lvl !== "number" || !Number.isInteger(lvl) || lvl < 0) {
					errors.push(`${at}.lvl is not a whole number >= 0.`);
				} else {
					if (lvl > prevLvl + 1) lvlJumps++;
					prevLvl = lvl;
				}
				if (typeof tab.panelId === "string") {
					groupPanels.add(tab.panelId);
					if (!(tab.panelId in panels)) unknownPanels.add(tab.panelId);
				}
				countNew(tab, SAMPLE_KEYS.tab, tabKeys);
			});
			if (groupPanels.size > 1) mixedGroups++;
			for (const p of groupPanels) panelsInWindow.set(p, (panelsInWindow.get(p) ?? 0) + 1);
		});
		for (const n of panelsInWindow.values()) if (n > 1) sharedPanels++;
	});
	report("tab", tabKeys, changes);

	if (errors.length > 20) errors.splice(20, errors.length - 20, `... and more errors.`);
	if (mixedGroups === 0 && sharedPanels === 0) {
		notes.push("Each group holds the tabs of one panel (window -> panel -> tabs).");
	} else {
		if (mixedGroups) notes.push(`${mixedGroups} group(s) mix tabs of more than one panel, so a group is not a panel.`);
		if (sharedPanels) notes.push(`${sharedPanels} panel(s) are split over more than one group in a window.`);
	}
	if (unknownPanels.size) notes.push(`Tabs use panel ids that are not in sidebar.panels: ${[...unknownPanels].join(", ")}.`);
	if (lvlJumps) notes.push(`${lvlJumps} tab(s) are more than one level deeper than the tab before them. The import fixes these levels.`);
	return result();
}

function newKeys(what: string, obj: Record<string, unknown>, known: string[], out: string[]): void {
	const extra = Object.keys(obj).filter(k => !known.includes(k));
	if (extra.length) out.push(`New ${what} field(s): ${extra.join(", ")}.`);
}

function countNew(obj: Record<string, unknown>, known: string[], into: Map<string, number>): void {
	for (const k of Object.keys(obj)) if (!known.includes(k)) into.set(k, (into.get(k) ?? 0) + 1);
}

function report(what: string, counts: Map<string, number>, out: string[]): void {
	if (!counts.size) return;
	const list = [...counts].map(([k, n]) => `${k} (${n})`).join(", ");
	out.push(`New ${what} field(s): ${list}.`);
}
