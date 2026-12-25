// Scene picker: paste a link, the catalogue the owner curates at /admin/ (Featured row, collections,
// the rest in his order), recent, favourites, filters, the SuperSplat tab. History, favourites and the
// filter live in the browser only and survive a reload. Each tab obeys only the filters TAB_FILTERS names
// (v0.7 item 4: the owner's catalogue is never hidden by the walls filter; a no-walls scene carries a
// badge). Every card has a Share button (v0.7 D1: share a scene without flying it; the link is the
// scene's page, share/links.ts).
import { parseSceneLink, parseZtxId, toggleFavourite, getFilter, setFilter, posterUrl, knownVersion, getLibrary, lastScene, pickerList, pickerEmpty, readCatalog, storefront, localText, sceneFacts, tabObeys } from '@gsfpv/scenes';
import type { CatalogCollection, CatalogScene, FilterKey, PickerRow, PickerTabId, SceneCatalog, SceneFacts, SceneFilter } from '@gsfpv/scenes';
import { h, clear } from './dom';
import { t, locale, LOCALES, chooseLocale } from '../i18n';
import type { Locale } from '../i18n';
import { APP_NAME, APP_VERSION, FORK_OF, FORK_OF_URL, FORK_OF_VERSION, FORK_OF_DATE, AUTHOR, AUTHOR_URL } from '../app-info';
import { openChangelog } from './changelog';
import { failureText } from '../session/open-error';
import { creditFacts } from '../scene-facts';
import { openSharePanel } from '../share/panel';
import { shareIcon } from '../share/icon';
import { cardDrawing } from '../share/links';
import { sharedOfPage } from '../share/page';
import type { ShareEntry } from '../share/links';
import { pickerTabs } from './picker-tabs';
import type { PickSource, PickerTab } from './picker-tabs';
import { loadZtxFeatured, ZTX_MODEL_URL } from './ztx-featured';

/** A scene of the curated catalogue with the admin's per-scan defaults (walls, dropFloaters, scale). */
export type ShowcaseScene = CatalogScene;

/**
 * The published catalogue (GET /api/catalog, the admin's list; the browser revalidates it by ETag),
 * else the static list shipped with the release when the API cannot answer in time.
 */
export async function loadCatalog(): Promise<SceneCatalog> {
    const sources: [string, RequestInit][] = [['/api/catalog', { signal: AbortSignal.timeout(4000) }], [`${import.meta.env.BASE_URL}showcase.json`, {}]];
    for (const [url, init] of sources) {
        try {
            const r = await fetch(url, init);
            const c = r.ok ? readCatalog(await r.json()) : null;
            if (c && c.scenes.length) return c;
        } catch {
            /* the next source */
        }
    }
    return { collections: [], scenes: [] };
}

export class ScenePicker {
    readonly root: HTMLDivElement;
    private list: HTMLDivElement;
    /** a built-in tab, or the id of a registered PickerTab (ui/picker-tabs.ts) */
    private tab: string = 'showcase';
    private filter: SceneFilter = getFilter();
    private showcase: ShowcaseScene[] = [];
    private catalog: SceneCatalog;
    /** the collection chip chosen on the catalogue tab (null: all) */
    private collection: string | null = null;
    private err: HTMLDivElement;
    private filters: HTMLDivElement;
    /** each filter control and the key it sets: hidden on a tab that does not obey it (TAB_FILTERS) */
    private controls: [FilterKey, HTMLElement][] = [];
    /** the registered tabs as the picker opened (a later registration shows in the next picker) */
    private extra: readonly PickerTab[] = pickerTabs().slice();
    private unmountExtra: (() => void) | null = null;
    /** a scene picked: `raw` is its id (a card) or the text pasted (a link, its ?budget= and ?stochastic kept) */
    onPick: ((raw: string, source: PickSource) => void) | null = null;
    /** a local project folder or one .sog/.ply file picked: files and the folder/file name */
    onLocal: ((files: File[], name: string) => void) | null = null;
    /** the share panel a card opened (it goes with the picker) */
    private sharePanel: { close(): void } | null = null;

    constructor(parent: HTMLElement, showcase: ShowcaseScene[], collections: CatalogCollection[] = []) {
        this.showcase = showcase;
        this.catalog = { scenes: showcase, collections };
        const input = h('input', { type: 'url', inputmode: 'url', class: 'scene-input', value: 'https://superspl.at/scene/a3fb929f', placeholder: t('scenes.paste.placeholder'), 'aria-label': t('scenes.paste'), autocomplete: 'off' }) as HTMLInputElement;
        this.err = h('div', { class: 'scene-error', role: 'alert' });
        const go = () => {
            const link = input.value.trim();
            if (!parseSceneLink(link) && !parseZtxId(link)) {
                this.err.textContent = t('error.invalid-link');
                return;
            }
            this.err.textContent = '';
            // the whole link, not only its id: SuperSplat's ?budget= and ?stochastic go with it (v0.7 lane R)
            this.onPick?.(link, 'paste');
        };
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
        const tabs = h('div', { class: 'tabs', role: 'tablist' });
        for (const k of ['showcase', 'recent', 'favourites'] as const) {
            tabs.append(h('button', { type: 'button', role: 'tab', class: 'tab', 'data-tab': k, 'aria-selected': String(k === this.tab), onclick: () => { this.tab = k; this.render(tabs); } }, t(`scenes.tab.${k}`)));
        }
        for (const x of this.extra) {
            tabs.append(h('button', { type: 'button', role: 'tab', class: 'tab', 'data-tab': x.id, 'aria-selected': 'false', onclick: () => { this.tab = x.id; this.render(tabs); } }, t(x.labelKey)));
        }
        const fCol = h('input', { type: 'checkbox', id: 'f-col' }) as HTMLInputElement;
        fCol.checked = this.filter.collisionOnly;
        fCol.addEventListener('change', () => { this.filter.collisionOnly = fCol.checked; setFilter(this.filter); this.render(tabs); });
        const fKind = h('select', { 'aria-label': t('scenes.filter.kind') }) as HTMLSelectElement;
        for (const k of ['all', 'interior', 'exterior'] as const) fKind.append(h('option', { value: k }, t(`scenes.filter.${k}`)));
        fKind.value = this.filter.kind;
        fKind.addEventListener('change', () => { this.filter.kind = fKind.value as SceneFilter['kind']; setFilter(this.filter); this.render(tabs); });
        const fFlown = h('select', { 'aria-label': t('scenes.filter.flown') }) as HTMLSelectElement;
        for (const k of ['all', 'flown', 'new'] as const) fFlown.append(h('option', { value: k }, k === 'all' ? t('scenes.filter.all') : t(`scenes.filter.${k}`)));
        fFlown.value = this.filter.flown;
        fFlown.addEventListener('change', () => { this.filter.flown = fFlown.value as SceneFilter['flown']; setFilter(this.filter); this.render(tabs); });
        this.list = h('div', { class: 'scene-grid' });
        // E.8: "Continue: <last scene>" comes first, whatever the tab
        const last = lastScene(getLibrary());
        const lastTitle = last ? showcase.find((s) => s.id === last.id)?.title ?? last.title ?? last.id : '';
        const cont = last
            ? h('div', { class: 'scene-continue-wrap' },
                h('button', { type: 'button', class: 'scene-card scene-continue', 'data-testid': 'scene-continue', 'data-scene': last.id, onclick: () => this.onPick?.(last.id, 'history') },
                    h('img', { src: posterUrl(last.id), alt: '', loading: 'lazy', width: 160, height: 90 }),
                    h('span', { class: 'scene-title' }, t('scenes.continue', { title: lastTitle }))),
                this.shareButton(last.id, lastTitle, 'recent'))
            : null;
        const fColLabel = h('label', { for: 'f-col' }, fCol, ' ', t('scenes.filter.collision'));
        this.controls = [['collisionOnly', fColLabel], ['kind', fKind], ['flown', fFlown]];
        this.filters = h('div', { class: 'filters' }, fColLabel, fKind, fFlown);
        // local scenes: a folder or a single .sog/.ply file, read in the browser (never uploaded)
        const folderInput = h('input', { type: 'file', multiple: true, hidden: true, 'data-testid': 'local-folder-input' }) as HTMLInputElement;
        folderInput.setAttribute('webkitdirectory', '');
        folderInput.addEventListener('change', () => {
            const list = Array.from(folderInput.files ?? []);
            folderInput.value = '';
            if (!list.length) return;
            this.err.textContent = '';
            const rel = list[0].webkitRelativePath || '';
            const folder = rel.includes('/') ? rel.split('/')[0] : list[0].name;
            this.onLocal?.(list, folder);
        });
        const fileInput = h('input', { type: 'file', accept: '.sog,.ply', hidden: true, 'data-testid': 'local-file-input' }) as HTMLInputElement;
        fileInput.addEventListener('change', () => {
            const f = fileInput.files?.[0];
            fileInput.value = '';
            if (!f) return;
            this.err.textContent = '';
            this.onLocal?.([f], f.name);
        });
        const localRow = h('div', { class: 'scene-local' },
            h('button', { type: 'button', class: 'btn', 'data-action': 'local-folder', onclick: () => folderInput.click() }, t('scenes.local.folder')),
            h('button', { type: 'button', class: 'btn', 'data-action': 'local-file', onclick: () => fileInput.click() }, t('scenes.local.file')),
            folderInput, fileInput,
            h('p', { class: 'muted small scene-local-hint' }, t('scenes.local.hint'))
        );
        // Start page order: brand header (logo + name + version/fork + language), then local files,
        // then everything SuperSplat-related (link/ID field, catalogue tabs, filters, cards).
        const langSelect = h('select', {
            class: 'home-lang-select', 'data-testid': 'home-language', 'aria-label': t('settings.language'),
            onchange: (e: Event) => chooseLocale((e.target as HTMLSelectElement).value as Locale)
        }) as HTMLSelectElement;
        for (const l of LOCALES) langSelect.append(h('option', { value: l }, t(`lang.${l}`)));
        langSelect.value = locale;
        const head = h('header', { class: 'home-head', 'data-testid': 'home-head' },
            h('div', { class: 'home-brand' },
                h('span', { class: 'home-logo' }, brandLogo()),
                h('div', { class: 'home-brand-text' },
                    h('div', { class: 'home-title-line' },
                        h('h1', {}, APP_NAME),
                        h('button', { type: 'button', class: 'home-ver', 'data-testid': 'home-version', 'aria-haspopup': 'dialog', title: t('home.changelog'), onclick: () => openChangelog(this.root) }, `v${APP_VERSION}`)),
                    h('p', { class: 'home-fork', 'data-testid': 'home-fork' },
                        t('home.forkPrefix'),
                        h('a', { href: FORK_OF_URL, target: '_blank', rel: 'noopener noreferrer', 'data-testid': 'fork-link' }, FORK_OF),
                        t('home.forkSuffix', { version: FORK_OF_VERSION, date: FORK_OF_DATE })),
                    h('p', { class: 'home-fork-note', 'data-testid': 'home-fork-note' }, t('home.forkNote')),
                    h('p', { class: 'home-author', 'data-testid': 'home-author' },
                        t('home.author'),
                        h('a', { href: AUTHOR_URL, target: '_blank', rel: 'noopener noreferrer', 'data-testid': 'author-link' }, AUTHOR)))),
            h('label', { class: 'home-lang' },
                h('span', { class: 'home-lang-label' }, t('settings.language')),
                langSelect));
        const localSection = h('section', { class: 'home-section home-local', 'data-testid': 'home-local' },
            h('h2', { class: 'home-h2' }, t('scenes.local.title')),
            localRow);
        // Zhitianxia: a link / ID field and the provider's featured models, the counterpart of the SuperSplat block below.
        // A picked model is handed over as its public link, so a bare 8-char id that happens to be all hex is never
        // mistaken for a SuperSplat scene id.
        const ztxInput = h('input', { type: 'text', inputmode: 'text', class: 'scene-input', value: `${ZTX_MODEL_URL}n2n1pw3l`, placeholder: t('scenes.ztx.placeholder'), 'aria-label': t('scenes.ztx.input'), autocomplete: 'off', 'data-testid': 'ztx-input' }) as HTMLInputElement;
        const goZtx = () => {
            const id = parseZtxId(ztxInput.value.trim());
            if (!id) {
                this.err.textContent = t('error.invalid-ztx');
                return;
            }
            this.err.textContent = '';
            this.onPick?.(`${ZTX_MODEL_URL}${id}`, 'paste');
        };
        ztxInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') goZtx(); });
        const ztxGrid = h('div', { class: 'scene-grid ztx-grid', 'data-testid': 'ztx-featured' });
        const ztxLoading = h('p', { class: 'muted small ztx-featured-note' }, t('scenes.ztx.loading'));
        const ztxFeatured = h('details', { class: 'provider-featured', 'data-testid': 'ztx-featured-disclosure' },
            h('summary', { class: 'provider-featured-title' }, t('scenes.ztx.featured')),
            ztxLoading, ztxGrid);
        const ztxSection = h('section', { class: 'home-section home-ztx', 'data-testid': 'home-ztx' },
            h('h2', { class: 'home-h2 provider-title' }, providerLogo('ztx'), t('scenes.ztx.title')),
            h('p', { class: 'scene-paste-hint', 'data-testid': 'ztx-paste-hint' }, t('scenes.ztx.hint')),
            h('div', { class: 'scene-paste' }, ztxInput, h('button', { type: 'button', class: 'btn primary', 'data-action': 'ztx-go', onclick: goZtx }, t('scenes.go'))),
            ztxFeatured);
        // The list is truly lazy: no catalogue request until the user opens the disclosure.
        let featuredRequested = false;
        ztxFeatured.addEventListener('toggle', () => {
            if (!ztxFeatured.open || featuredRequested) return;
            featuredRequested = true;
            void loadZtxFeatured(12).then((items) => {
                if (!ztxLoading.isConnected) return; // the picker went while the list was loading
                ztxLoading.remove();
                if (!items.length) {
                    ztxGrid.append(h('p', { class: 'empty' }, t('scenes.ztx.empty')));
                    return;
                }
                for (const m of items) {
                    const title = (m.name ?? '').trim() || m.id;
                    const author = (m.user?.nickname ?? '').trim();
                    const card = h('button', { type: 'button', class: 'scene-card', 'data-ztx': m.id, onclick: () => { this.err.textContent = ''; this.onPick?.(`${ZTX_MODEL_URL}${m.id}`, 'paste'); } },
                        m.cover_image ? h('img', { src: m.cover_image, alt: '', loading: 'lazy', width: 320, height: 180, referrerpolicy: 'no-referrer' }) : null,
                        h('span', { class: 'scene-title' }, title),
                        author ? h('span', { class: 'scene-meta' }, t('scenes.ztx.by', { author })) : null);
                    ztxGrid.append(h('div', { class: 'scene-cell' }, card));
                }
            });
        });
        const superFeatured = h('details', { class: 'provider-featured', 'data-testid': 'supersplat-featured-disclosure' },
            h('summary', { class: 'provider-featured-title' }, t('scenes.tab.showcase')),
            tabs, this.filters, this.list);
        const superSection = h('section', { class: 'home-section home-super', 'data-testid': 'home-super' },
            h('h2', { class: 'home-h2 provider-title' }, providerLogo('super'), t('scenes.supersplat.title')),
            h('p', { class: 'scene-paste-hint', 'data-testid': 'scene-paste-hint' }, t('scenes.paste.hint')),
            h('div', { class: 'scene-paste' }, input, h('button', { type: 'button', class: 'btn primary', onclick: go }, t('scenes.go'))),
            cont,
            superFeatured);
        this.root = h('div', { class: 'screen scenes interactive' }, head, this.err, localSection, ztxSection, superSection);
        parent.append(this.root);
        this.render(tabs);
    }

    /** The open tab as a built-in tab id (a registered tab counts as the catalogue; its own filters are its business). */
    private builtinTab(): PickerTabId {
        return this.tab === 'recent' || this.tab === 'favourites' ? this.tab : 'showcase';
    }

    showError(code: string, msg?: string): void {
        // one plain line with what to do next (session/open-error.ts: the four reasons, GSAF, the other codes)
        this.err.textContent = failureText(code, msg ?? '', t);
    }

    /**
     * The built-in tab's cards (@gsfpv/scenes pickerList; favourites keep the title and walls they were
     * starred with) and the text for an empty tab: the filter's when it hid every card, else the tab's own.
     */
    private items(): { rows: (PickerRow & { meta?: ShowcaseScene })[]; empty: string } {
        const tab = this.builtinTab();
        const byId = new Map(this.showcase.map((s) => [s.id, s]));
        const list = pickerList(tab, this.showcase, getLibrary(), this.filter);
        return { rows: list.rows.map((r) => ({ ...r, meta: byId.get(r.id) })), empty: t(`scenes.empty.${pickerEmpty(tab, list)}`) };
    }

    private render(tabs: HTMLElement): void {
        for (const b of tabs.querySelectorAll('button')) b.setAttribute('aria-selected', String(b.getAttribute('data-tab') === this.tab));
        this.unmountExtra?.();
        this.unmountExtra = null;
        clear(this.list);
        const x = this.extra.find((e) => e.id === this.tab);
        this.filters.hidden = !!x?.ownFilters;
        // a built-in tab shows only the controls it obeys (the catalogue has no walls filter: item 4)
        for (const [key, el] of this.controls) el.hidden = !x && !tabObeys(this.builtinTab(), key);
        if (x) {
            const pick = (raw: string, source: PickSource): void => {
                if (!parseSceneLink(raw)) { this.err.textContent = t('error.invalid-link'); return; }
                this.err.textContent = '';
                this.onPick?.(raw.trim(), source);
            };
            this.unmountExtra = x.mount(this.list, { pick, showError: (c, m) => this.showError(c, m), share: (id, facts) => this.share(id, 'picker', facts), filter: this.filter }) || null;
            return;
        }
        const { rows: items, empty } = this.items();
        if (items.length === 0) {
            this.list.append(h('p', { class: 'empty' }, empty));
            return;
        }
        if (this.tab !== 'showcase') {
            for (const s of items) this.list.append(this.cell(s, tabs, false));
            return;
        }
        // the storefront: Featured (pinned) on top, collection chips, then the rest in the admin's order
        const shop = storefront(items, this.catalog, this.collection);
        if (shop.featured.length) {
            const row = h('div', { class: 'sf-row', role: 'list', 'data-testid': 'featured' });
            row.addEventListener('keydown', (e) => arrowFocus(e, row));
            for (const s of shop.featured) row.append(h('div', { role: 'listitem', class: 'sf-item' }, this.cell(s, tabs, true)));
            this.list.append(h('section', { class: 'sf-featured', 'aria-label': t('scenes.featured') }, h('h2', { class: 'sf-head' }, t('scenes.featured')), row));
        }
        if (shop.collections.length) {
            const chip = (id: string | null, label: string): HTMLButtonElement => h('button', {
                type: 'button', class: 'tab sf-chip', 'data-collection': id ?? '', 'aria-pressed': String(this.collection === id),
                onclick: () => { this.collection = id; this.render(tabs); }
            }, label);
            this.list.append(h('div', { class: 'sf-chips', role: 'group', 'aria-label': t('scenes.collections') },
                chip(null, t('scenes.collection.all')), ...shop.collections.map((c) => chip(c.id, localText(c.title, locale)))));
        }
        if (shop.featured.length && shop.rest.length) this.list.append(h('h2', { class: 'sf-head' }, t('scenes.more')));
        for (const s of shop.rest) this.list.append(this.cell(s, tabs, false));
    }

    /** One card and its favourite star; `big`: a Featured card (large poster, the admin's pitch line). */
    private cell(s: PickerRow & { meta?: ShowcaseScene }, tabs: HTMLElement, big: boolean): HTMLElement {
        const m = s.meta;
        const star = h('button', { type: 'button', class: `star ${s.fav ? 'on' : ''}`, 'aria-label': s.fav ? t('scenes.card.unfav') : t('scenes.card.fav'), 'aria-pressed': String(s.fav), onclick: (e: Event) => { e.stopPropagation(); toggleFavourite(s.id, { title: s.title, hasCollision: s.collision }); this.render(tabs); } }, '★');
        const pitch = big ? localText(m?.pitch, locale) : '';
        // walls not known (a favourite starred before it was opened, by an older release): nothing said
        const walls = s.collision === null ? null
            : h('span', { class: `sf-badge ${s.collision ? 'walls' : 'nowalls'}` }, s.collision ? `${t('scenes.card.walls')}${m?.voxelCm ? ` · ${m.voxelCm} cm` : ''}` : t('scenes.card.noWalls'));
        const extra = [m?.sizeMb ? `${m.sizeMb} MB` : '', m?.license ?? '', s.flights ? t('scenes.card.flown', { n: s.flights }) : ''].filter(Boolean).join(' · ');
        const card = h('button', { type: 'button', class: `scene-card${big ? ' sf-big' : ''}`, 'data-scene': s.id, onclick: () => this.onPick?.(s.id, this.tab === 'showcase' ? 'showcase' : 'history') },
            h('img', { src: m?.thumb ?? posterUrl(s.id, big ? 'l' : 'm', m?.version ?? knownVersion(s.id)), alt: '', loading: 'lazy', width: big ? 640 : 320, height: big ? 360 : 180 }),
            h('span', { class: 'scene-title' }, s.title),
            pitch ? h('span', { class: 'sf-pitch' }, pitch) : null,
            m?.author ? h('span', { class: 'scene-meta' }, t('scenes.card.by', { author: m.author })) : null,
            h('span', { class: 'scene-meta sf-meta' }, walls, extra ? h('span', {}, extra) : null)
        );
        return h('div', { class: 'scene-cell' }, card, star, this.shareButton(s.id, s.title, this.tab === 'recent' ? 'recent' : 'picker'));
    }

    /**
     * Share a scene from the picker: no flight, no picture, so the link is the scene's page
     * (share/links.ts), drawn as the card opens it (the catalogue's render: cardDrawing). The panel
     * goes beside the picker, not into it: the picker scrolls, a panel inside it would sit at the top
     * of its content.
     */
    private share(id: string, entry: ShareEntry, listed: SceneFacts = {}): void {
        const meta = this.showcase.find((s) => s.id === id);
        this.sharePanel = openSharePanel({ parent: this.root.parentElement ?? document.body, onClose: () => { this.sharePanel = null; } },
            { entry, scene: creditFacts(id, meta, { ...sceneFacts(id), ...listed }), drawing: cardDrawing(meta), shared: sharedOfPage(id, { meta }) }) ?? this.sharePanel;
    }

    /** A card's round Share button (under the star). */
    private shareButton(id: string, title: string, entry: ShareEntry): HTMLButtonElement {
        const name = t('share.picker', { title });
        const b = h('button', { type: 'button', class: 'scene-share', 'data-action': 'scene-share', 'data-scene': id, 'aria-label': name, title: name, onclick: (e: Event) => { e.stopPropagation(); this.share(id, entry); } });
        b.append(shareIcon());
        return b;
    }

    remove(): void {
        this.sharePanel?.close();
        this.unmountExtra?.();
        this.unmountExtra = null;
        this.root.remove();
    }
}

/** Identify the source platform using its own published website favicon.
 * These are remote references, not bundled or modified marks. Generic initials are shown offline.
 */
function providerLogo(provider: 'ztx' | 'super'): HTMLElement {
    const src = provider === 'ztx'
        ? 'https://3d.explorerglobal.cn/favicon.svg'
        : 'https://superspl.at/supersplat-logo.svg';
    const badge = h('span', { class: 'provider-logo-fallback' }, provider === 'ztx' ? 'ZT' : 'SS');
    const img = h('img', { alt: '', class: 'provider-logo-image', width: 24, height: 24,
        referrerpolicy: 'no-referrer', decoding: 'async', hidden: true });
    img.addEventListener('load', () => { img.hidden = false; badge.hidden = true; });
    img.addEventListener('error', () => { img.hidden = true; badge.hidden = false; });
    img.src = src;
    return h('span', { class: 'provider-logo', 'aria-hidden': 'true', 'data-provider-logo': provider }, badge, img);
}

/** Use the same project icon for the home screen and favicon. */
function brandLogo(): HTMLImageElement {
    return h('img', { src: `${import.meta.env.BASE_URL}icon.svg`, alt: '', class: 'home-logo-svg' });
}

/** Left/Right (and Home/End) move between the cards of a horizontal row; Tab still leaves it. */
function arrowFocus(e: KeyboardEvent, row: HTMLElement): void {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const cards = [...row.querySelectorAll<HTMLElement>('.scene-card')];
    const i = cards.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? cards.length - 1 : Math.max(0, Math.min(cards.length - 1, i + (e.key === 'ArrowRight' ? 1 : -1)));
    e.preventDefault();
    cards[j].focus();
    cards[j].scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
