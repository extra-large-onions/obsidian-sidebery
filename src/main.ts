import { ItemView, Plugin, TFile, WorkspaceLeaf } from 'obsidian';

const SIDEBERY_VIEW_TYPE = 'sidebery-snapshot-view';

// ── Types ────────────────────────────────────────────────────────────────────

interface SideberyTab {
	url: string;
	title: string;
	panelId?: string;
	lvl?: number;
}

interface SideberySnapshot {
	id?: string;
	time?: number;
	tabs?: SideberyTab[][][];
	sidebar?: Record<string, unknown>;
	containers?: Record<string, unknown>;
}

function isSideberySnapshot(data: unknown): data is SideberySnapshot {
	if (typeof data !== 'object' || data === null) return false;
	const d = data as Record<string, unknown>;
	return Array.isArray(d.tabs) && typeof d.time === 'number';
}

// ── View ─────────────────────────────────────────────────────────────────────

class SideberySnapshotView extends ItemView {
	private fileName = '';

	constructor(leaf: WorkspaceLeaf) {
		super(leaf);
	}

	getViewType(): string { return SIDEBERY_VIEW_TYPE; }
	getDisplayText(): string { return 'Sidebery Snapshot'; }
	getIcon(): string { return 'layout-list'; }

	async onOpen(): Promise<void> {
		this.renderDropZone();
	}

	async onClose(): Promise<void> {
		this.contentEl.empty();
	}

	// ── Drop zone ─────────────────────────────────────────────────────────────

	private renderDropZone(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('sidebery-snapshot-view');

		const zone = contentEl.createEl('div', { cls: 'snp-drop-zone' });
		zone.createEl('div', { cls: 'snp-drop-icon', text: '📂' });
		zone.createEl('div', { cls: 'snp-drop-label', text: 'Drop a Sidebery snapshot' });
		zone.createEl('div', { cls: 'snp-drop-hint', text: 'Drag a .json file here from the file explorer or from your OS' });

		zone.addEventListener('dragover', e => {
			e.preventDefault();
			zone.addClass('is-drag-over');
		});

		zone.addEventListener('dragleave', e => {
			if (!zone.contains(e.relatedTarget as Node)) {
				zone.removeClass('is-drag-over');
			}
		});

		zone.addEventListener('drop', async (e: DragEvent) => {
			e.preventDefault();
			e.stopPropagation();
			zone.removeClass('is-drag-over');
			await this.handleDrop(e);
		});
	}

	private async handleDrop(e: DragEvent): Promise<void> {
		// 1. OS file drag (from Windows Explorer / Finder)
		if (e.dataTransfer?.files?.length) {
			const file = e.dataTransfer.files[0];
			if (file) {
				try {
					const text = await file.text();
					this.loadFromText(file.name, text);
					return;
				} catch {
					this.showError('Could not read dropped file.');
					return;
				}
			}
		}

		// 2. Obsidian internal drag (from the vault file tree)
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const draggable = (this.app as any).dragManager?.draggable;
		if (draggable?.file instanceof TFile) {
			const tfile = draggable.file as TFile;
			try {
				const text = await this.app.vault.read(tfile);
				this.loadFromText(tfile.name, text);
				return;
			} catch {
				this.showError('Could not read file from vault.');
				return;
			}
		}

		// 3. text/plain fallback (Obsidian sometimes passes a vault path)
		const plain = e.dataTransfer?.getData('text/plain')?.trim();
		if (plain) {
			const tfile = this.app.vault.getAbstractFileByPath(plain);
			if (tfile instanceof TFile) {
				try {
					const text = await this.app.vault.read(tfile);
					this.loadFromText(tfile.name, text);
					return;
				} catch { /* fall through */ }
			}
		}

		this.showError('Could not identify the dropped file. Try dragging a .json snapshot.');
	}

	private loadFromText(name: string, text: string): void {
		this.fileName = name;

		let data: unknown;
		try {
			data = JSON.parse(text);
		} catch {
			this.showError('File is not valid JSON.');
			return;
		}

		if (!isSideberySnapshot(data)) {
			this.showError('This JSON does not look like a Sidebery snapshot\n(missing "tabs" or "time" fields).');
			return;
		}

		this.renderSnapshot(data);
	}

	private showError(msg: string): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('sidebery-snapshot-view');

		const wrap = contentEl.createEl('div', { cls: 'snp-error-wrap' });
		wrap.createEl('div', { cls: 'snp-error-msg', text: msg });
		const back = wrap.createEl('button', { cls: 'snp-back-btn', text: '← Try another file' });
		back.addEventListener('click', () => this.renderDropZone());
	}

	// ── Snapshot renderer ─────────────────────────────────────────────────────

	private renderSnapshot(data: SideberySnapshot): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('sidebery-snapshot-view');

		// Back button
		const topBar = contentEl.createEl('div', { cls: 'snp-topbar' });
		const backBtn = topBar.createEl('button', { cls: 'snp-back-btn', text: '← Load another' });
		backBtn.addEventListener('click', () => this.renderDropZone());

		// Header
		const header = contentEl.createEl('div', { cls: 'snp-header' });
		header.createEl('h2', { cls: 'snp-title', text: 'Sidebery Snapshot' });
		if (this.fileName) {
			header.createEl('div', { cls: 'snp-filename', text: this.fileName });
		}
		if (data.time) {
			header.createEl('div', {
				cls: 'snp-date',
				text: new Date(data.time).toLocaleString(),
			});
		}
		const tabs = data.tabs ?? [];
		let total = 0;
		tabs.forEach(win => win.forEach(c => (total += c.length)));
		header.createEl('div', {
			cls: 'snp-meta',
			text: `${tabs.length} window${tabs.length !== 1 ? 's' : ''} · ${total} tab${total !== 1 ? 's' : ''}`,
		});

		// Windows
		tabs.forEach((windowContainers, wi) => {
			const allTabs = windowContainers.flat();
			if (allTabs.length === 0) return;

			const isPrivate = allTabs[0]?.url === 'about:privatebrowsing';

			const winEl = contentEl.createEl('div', { cls: 'snp-window' });
			const winHead = winEl.createEl('div', { cls: 'snp-window-head' });
			const toggle = winHead.createEl('span', { cls: 'snp-win-toggle', text: '▼' });
			winHead.createEl('span', {
				cls: 'snp-win-label',
				text: isPrivate ? `🔒 Private Window ${wi + 1}` : `Window ${wi + 1}`,
			});
			winHead.createEl('span', { cls: 'snp-win-count', text: ` (${allTabs.length})` });

			const winBody = winEl.createEl('div', { cls: 'snp-window-body' });

			winHead.addEventListener('click', () => {
				const collapsed = winBody.hasClass('is-collapsed');
				winBody.toggleClass('is-collapsed', !collapsed);
				toggle.textContent = collapsed ? '▼' : '▶';
			});

			windowContainers.forEach(containerTabs => {
				if (containerTabs.length > 0) this.renderTabTree(containerTabs, winBody);
			});
		});
	}

	// ── Tab tree ──────────────────────────────────────────────────────────────

	private renderTabTree(flatTabs: SideberyTab[], container: HTMLElement): void {
		const rootUl = container.createEl('ul', { cls: 'snp-tab-list' });
		const stack: { ul: HTMLElement; lvl: number }[] = [{ ul: rootUl, lvl: -1 }];

		for (const tab of flatTabs) {
			const lvl = tab.lvl ?? 0;

			while (stack.length > 1 && (stack[stack.length - 1] as { ul: HTMLElement; lvl: number }).lvl >= lvl) {
				stack.pop();
			}

			const parentUl = (stack[stack.length - 1] as { ul: HTMLElement; lvl: number }).ul;
			const li = parentUl.createEl('li', { cls: 'snp-tab-item' });
			const row = li.createEl('div', { cls: 'snp-tab-row' });

			const toggleEl = row.createEl('span', { cls: 'snp-tab-toggle' });

			this.addFavicon(row, tab.url);

			const titleEl = row.createEl('span', { cls: 'snp-tab-title' });
			titleEl.textContent = tab.title || tab.url;
			titleEl.title = tab.url;

			if (!tab.url.startsWith('about:')) {
				const linkBtn = row.createEl('a', {
					cls: 'snp-tab-link',
					href: tab.url,
					attr: { title: tab.url, 'aria-label': 'Open in browser' },
				});
				linkBtn.createEl('span', { text: '↗' });
				linkBtn.addEventListener('click', e => {
					e.preventDefault();
					e.stopPropagation();
					window.open(tab.url, '_blank');
				});
			}

			const childUl = li.createEl('ul', { cls: 'snp-tab-children' });

			row.addEventListener('click', e => {
				if ((e.target as HTMLElement).closest('.snp-tab-link')) return;
				if (childUl.children.length === 0) return;
				const c = childUl.hasClass('is-collapsed');
				childUl.toggleClass('is-collapsed', !c);
				toggleEl.textContent = c ? '▼' : '▶';
			});

			stack.push({ ul: childUl, lvl });
		}

		this.stampToggles(rootUl);
	}

	private addFavicon(parent: HTMLElement, url: string): void {
		try {
			const hostname = new URL(url).hostname;
			if (hostname) {
				const img = parent.createEl('img', { cls: 'snp-favicon' });
				img.width = 16;
				img.height = 16;
				img.alt = '';
				img.src = `https://www.google.com/s2/favicons?domain=${hostname}&sz=16`;
				img.onerror = () => img.replaceWith(this.genericFavicon());
				return;
			}
		} catch { /* invalid URL */ }
		parent.appendChild(this.genericFavicon());
	}

	private genericFavicon(): HTMLElement {
		return createEl('span', { cls: 'snp-favicon snp-favicon-generic', text: '🌐' });
	}

	private stampToggles(ul: HTMLElement): void {
		ul.querySelectorAll('li.snp-tab-item').forEach(liEl => {
			const childUl = liEl.querySelector(':scope > ul.snp-tab-children') as HTMLElement | null;
			const toggleEl = liEl.querySelector(':scope > .snp-tab-row > .snp-tab-toggle') as HTMLElement | null;
			if (!childUl || !toggleEl) return;
			if (childUl.children.length > 0) {
				toggleEl.textContent = '▼';
				toggleEl.addClass('has-children');
			}
		});
	}
}

// ── Plugin ───────────────────────────────────────────────────────────────────

export default class SideberyPlugin extends Plugin {
	async onload() {
		this.registerView(SIDEBERY_VIEW_TYPE, leaf => new SideberySnapshotView(leaf));

		this.addRibbonIcon('layout-list', 'Sidebery Snapshot Viewer', () => this.openView());

		this.addCommand({
			id: 'open-sidebery-snapshot-viewer',
			name: 'Open Sidebery Snapshot Viewer',
			callback: () => this.openView(),
		});
	}

	onunload() {}

	private async openView(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(SIDEBERY_VIEW_TYPE);
		if (existing.length > 0) {
			this.app.workspace.revealLeaf(existing[0] as WorkspaceLeaf);
			return;
		}
		const leaf = this.app.workspace.getLeaf('tab');
		await leaf.setViewState({ type: SIDEBERY_VIEW_TYPE, active: true });
		this.app.workspace.revealLeaf(leaf);
	}
}
