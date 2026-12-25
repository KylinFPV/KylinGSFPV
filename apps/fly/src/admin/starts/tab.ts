// The admin's Starts tab (lane p-start-server, S3; the owner: pilots must not break the normal starts): the starts pilots offered,
// per scan, each with its numbers and a picture from above that this page draws from the scan's walls, and three actions: Accept (the
// offer becomes the scan's start in the catalogue DRAFT; the Scenes tab's Publish makes it live, with history and restore), Edit (the
// numbers corrected before Accept) and Reject. "Back to the scan's own start" takes the accepted start out of the draft. A start
// that fails the page's own check (model.ts startHealth) is marked broken and cannot be accepted as it is.
// A tab of its own, not a part of the Scenes tab's editor: the offers come for many scans at once and the tab carries their count,
// as the Tracks tab does for the courses pilots send.
import { h, clear } from '../../ui/dom';
import { locale, t } from '../i18n';
import type { AdminClient, CatalogState } from '../api';
import { ApiError } from '../api';
import { confirmStep } from '../tracks/model';
import { StartsAdminClient } from './api';
import { STARTS_PER_SCENE, TOP_VIEW_HALF_M, acceptBody, distanceM, editedPose, fieldsOf, headingTip, heightOverGround, pixelOf, scenesOf, startHealth, topView, topViewRgba } from './model';
import type { DefaultStart, SceneStarts, StartHealth, StartOffer, StartsState } from './model';
import { loadScanWalls } from './walls';
import type { ScanWalls } from './walls';

const CONFIRM_MS = 6000;
const PIC_PX = 160;

const f1 = (n: number): string => n.toFixed(1);
const placeVars = (p: readonly number[], yaw: number): Record<string, string> => ({ x: f1(p[0]!), y: f1(p[1]!), z: f1(p[2]!), yaw: String(Math.round(yaw)) });

function dateTime(iso: string): string {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '-' : d.toLocaleString(locale, { year: '2-digit', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

const sameStart = (a: DefaultStart | null, b: DefaultStart | null): boolean =>
    a === b || (a !== null && b !== null && a.v === b.v && a.yawDeg === b.yawDeg && a.p.every((c, i) => c === b.p[i]));

export class StartsTab {
    readonly root: HTMLElement;
    private readonly client: StartsAdminClient;
    private st: StartsState | null = null;
    private titles = new Map<string, string>();
    /** the walls of `<scene>/v<N>`, read once a tab */
    private readonly walls = new Map<string, Promise<ScanWalls>>();
    /** the offer whose numbers are being edited */
    private editing: string | null = null;
    /** the action that asked "sure?": `reject:<id>`, `own:<scene>` */
    private confirming: string | null = null;
    private confirmTimer: ReturnType<typeof setTimeout> | null = null;
    private askedAt = 0;
    private busy = false;

    constructor(private readonly api: AdminClient, private readonly say: (msg: string, bad?: boolean) => void,
        private readonly onCount: (unreviewed: number) => void = () => undefined, private readonly openScenes: () => void = () => undefined) {
        this.client = new StartsAdminClient(api);
        this.root = h('div', { class: 'tab-body starts', 'data-testid': 'starts' });
    }

    async flush(): Promise<void> {
        if (this.confirmTimer !== null) clearTimeout(this.confirmTimer);
    }

    async load(): Promise<void> {
        this.st = await this.client.state();
        const cat = await this.api.get<CatalogState>('catalog');
        this.titles = new Map([...(cat.published?.scenes ?? []), ...cat.draft.scenes].map((s) => [s.id, s.title]));
        this.onCount(this.st.unreviewed);
        this.render();
    }

    private wallsOf(scene: string, v: number): Promise<ScanWalls> {
        const k = `${scene}/v${v}`;
        let w = this.walls.get(k);
        if (!w) {
            w = loadScanWalls(scene, v).catch((): ScanWalls => ({ col: null, own: null }));
            this.walls.set(k, w);
        }
        return w;
    }

    private fail(e: unknown): void {
        const why = e instanceof ApiError ? e.reason || `http-${e.status}` : e instanceof Error ? e.message : String(e);
        const key = `admin.starts.reason.${why}`;
        const w = t(key);
        this.say(t('admin.starts.error', { why: w === key ? why : w }), true);
    }

    private async act(fn: () => Promise<unknown>, done: string | ((answer: unknown) => string)): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        this.confirming = null;
        try {
            const answer = await fn();
            this.editing = null;
            this.say(typeof done === 'string' ? done : done(answer));
            await this.load();
        } catch (e) {
            this.fail(e);
        } finally {
            this.busy = false;
            this.render();
        }
    }

    /** The first click asks "sure?", the second within CONFIRM_MS does it (the Tracks tab's rule). */
    private sure(key: string, fn: () => void): void {
        const step = confirmStep(this.confirming, this.askedAt, key, Date.now());
        if (step === 'ignore') return;
        if (this.confirmTimer !== null) clearTimeout(this.confirmTimer);
        if (step === 'do') {
            this.confirming = null;
            fn();
            return;
        }
        this.confirming = key;
        this.askedAt = Date.now();
        this.confirmTimer = setTimeout(() => {
            this.confirming = null;
            this.render();
        }, CONFIRM_MS);
        this.render();
    }

    private render(): void {
        clear(this.root);
        const st = this.st;
        const refresh = h('button', { type: 'button', class: 'btn small', 'data-action': 's-refresh', onclick: () => void this.load().then(() => this.say(t('admin.starts.refreshed'))).catch((e) => this.fail(e)) }, t('admin.starts.refresh'));
        this.root.append(h('section', { class: 'card' },
            h('h2', {}, t('admin.starts.title')),
            h('p', { class: 'muted' }, t('admin.starts.help')),
            st ? h('p', { class: 'muted', 'data-testid': 's-walls' }, t(st.walls ? 'admin.starts.walls.server' : 'admin.starts.walls.page')) : '',
            refresh));
        const scenes = st ? scenesOf(st) : [];
        if (st && scenes.length === 0) this.root.append(h('p', { class: 'card', 'data-testid': 's-empty' }, t('admin.starts.empty')));
        for (const s of scenes) this.root.append(this.renderScene(s));
    }

    private renderScene(s: SceneStarts): HTMLElement {
        const title = this.titles.get(s.scene);
        const live = h('p', { 'data-testid': 's-live' }, s.published ? t('admin.starts.live.accepted', placeVars(s.published.p, s.published.yawDeg)) : t('admin.starts.live.own'));
        const card = h('section', { class: 'card s-scene', 'data-scene': s.scene },
            h('h3', {}, title ? t('admin.starts.scene', { title, scene: s.scene }) : s.scene), live);
        if (s.published) {
            const pub = s.published;
            const mark = h('p', { class: 'muted', 'data-testid': 's-live-health' }, t('admin.starts.reading'));
            card.append(mark);
            void this.wallsOf(s.scene, pub.v).then((w) => {
                const hs = startHealth(w.col, pub.p);
                mark.textContent = hs === 'ok' || hs === 'no-walls' ? t(`admin.starts.health.${hs}`) : `${t(`admin.starts.health.${hs}`)}. ${t('admin.starts.liveBrokenNote')}`;
                mark.className = hs === 'ok' || hs === 'no-walls' ? 'muted' : 'bad';
            });
        }
        if (!sameStart(s.draft, s.published)) {
            card.append(h('p', { class: 'bad', 'data-testid': 's-draft' }, s.draft ? t('admin.starts.draft.accepted', placeVars(s.draft.p, s.draft.yawDeg)) : t('admin.starts.draft.own')),
                h('button', { type: 'button', class: 'btn small primary', 'data-action': 's-to-scenes', onclick: () => this.openScenes() }, t('admin.starts.toScenes')));
        }
        if (s.draft) {
            const key = `own:${s.scene}`;
            card.append(h('button', { type: 'button', class: `btn small${this.confirming === key ? ' primary' : ''}`, 'data-action': 's-own', disabled: this.busy,
                onclick: () => this.sure(key, () => void this.act(() => this.client.own(s.scene), (a) => t((a as { removed?: boolean }).removed ? 'admin.starts.ownDone' : 'admin.starts.ownNone'))) },
            this.confirming === key ? t('admin.starts.sure') : t('admin.starts.own')));
        }
        if (s.offers.length) card.append(h('p', { class: 'muted', 'data-testid': 's-count' }, t('admin.starts.offers', { n: s.offers.length })));
        if (s.dropped) card.append(h('p', { class: 'muted', 'data-testid': 's-dropped' }, t('admin.starts.dropped', { n: s.dropped, max: STARTS_PER_SCENE })));
        const ul = h('ul', { class: 'rows' });
        for (const o of s.offers) ul.append(this.renderOffer(o, s));
        card.append(ul);
        return card;
    }

    private renderOffer(o: StartOffer, s: SceneStarts): HTMLElement {
        const canvas = h('canvas', { width: PIC_PX, height: PIC_PX, class: 's-pic', 'data-testid': 's-pic', 'aria-label': t('admin.starts.pic', { m: 2 * TOP_VIEW_HALF_M }) }) as HTMLCanvasElement;
        const height = h('span', { 'data-testid': 's-height' }, t('admin.starts.reading'));
        const dist = h('span', { 'data-testid': 's-distance' }, '');
        const health = h('span', { class: 'muted', 'data-testid': 's-health' }, '');
        const accept = h('button', { type: 'button', class: 'btn small primary', 'data-action': 's-accept', disabled: true,
            onclick: () => void this.act(() => this.client.accept(o.id, {}), t('admin.starts.acceptedDone')) }, t('admin.starts.accept'));
        const rejectKey = `reject:${o.id}`;
        const info = h('div', { class: 'row-info' },
            h('strong', { 'data-testid': 's-place' }, t('admin.starts.place', placeVars(o.p, o.yawDeg))),
            height,
            h('span', { 'data-testid': 's-heading' }, t('admin.starts.heading', placeVars(o.p, o.yawDeg))),
            dist,
            h('span', { class: 'muted', 'data-testid': 's-meta' }, t('admin.starts.meta', { at: dateTime(o.at), release: o.release, v: o.v })),
            health);
        const actions = h('div', { class: 'row-actions' }, accept,
            h('button', { type: 'button', class: 'btn small', 'data-action': 's-edit', disabled: this.busy, onclick: () => { this.editing = this.editing === o.id ? null : o.id; this.render(); } }, t('admin.starts.edit')),
            h('button', { type: 'button', class: `btn small${this.confirming === rejectKey ? ' primary' : ''}`, 'data-action': 's-reject', disabled: this.busy,
                onclick: () => this.sure(rejectKey, () => void this.act(() => this.client.reject(o.id), t('admin.starts.rejectedDone'))) },
            this.confirming === rejectKey ? t('admin.starts.sure') : t('admin.starts.reject')));
        const li = h('li', { class: 'row', 'data-id': o.id }, h('div', { class: 'row-main' }, canvas, info), actions);
        if (this.editing === o.id) li.append(this.editForm(o));
        void this.wallsOf(o.scene, o.v).then((w) => {
            const hs = this.healthWords(w, o.p, health);
            accept.disabled = this.busy || !(hs === 'ok' || hs === 'no-walls');
            if (accept.disabled && !this.busy) health.textContent = `${health.textContent} ${t('admin.starts.brokenNoAccept')}`;
            if (!w.col) {
                height.textContent = t('admin.starts.health.no-walls');
                return;
            }
            const gh = heightOverGround(w.col, o.p);
            height.textContent = gh === null ? t('admin.starts.heightNone') : t('admin.starts.height', { m: f1(gh) });
            // the present start: the live accepted start of the same scan version, else the scan's own start
            const present = s.published && s.published.v === o.v ? { p: s.published.p, words: 'admin.starts.fromAccepted' } : w.own ? { p: w.own, words: 'admin.starts.fromOwn' } : null;
            dist.textContent = present ? t(present.words, { m: f1(distanceM(o.p, present.p)) }) : t('admin.starts.fromNone');
            this.draw(canvas, w, o, present?.p ?? null);
        });
        return li;
    }

    /** writes the page's check of `p` into `el` and gives it back */
    private healthWords(w: ScanWalls, p: readonly number[], el: HTMLElement): StartHealth {
        const hs = startHealth(w.col, p);
        el.textContent = t(`admin.starts.health.${hs}`);
        el.className = hs === 'ok' ? 'muted' : hs === 'no-walls' ? 'muted' : 'bad';
        return hs;
    }

    /** The picture from above: the walls round the offer, the offer as a yellow dot with its heading, the present start as a blue ring. */
    private draw(canvas: HTMLCanvasElement, w: ScanWalls, o: StartOffer, present: readonly number[] | null): void {
        const ctx = canvas.getContext('2d');
        if (!ctx || !w.col) return;
        const v = topView(w.col, o.p);
        const img = new ImageData(topViewRgba(v), v.n, v.n);
        const tmp = document.createElement('canvas');
        tmp.width = tmp.height = v.n;
        tmp.getContext('2d')?.putImageData(img, 0, 0);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(tmp, 0, 0, PIC_PX, PIC_PX);
        const at = pixelOf(v, o.p, PIC_PX)!;
        const tip = headingTip(at[0], at[1], o.yawDeg, 22);
        ctx.strokeStyle = '#ffd400';
        ctx.fillStyle = '#ffd400';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(at[0], at[1]);
        ctx.lineTo(tip[0], tip[1]);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(at[0], at[1], 5, 0, 2 * Math.PI);
        ctx.fill();
        const pp = present ? pixelOf(v, present, PIC_PX) : null;
        if (pp) {
            ctx.strokeStyle = '#4aa8ff';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(pp[0], pp[1], 7, 0, 2 * Math.PI);
            ctx.stroke();
        }
    }

    private editForm(o: StartOffer): HTMLElement {
        const f0 = fieldsOf(o);
        const input = (k: 'x' | 'y' | 'z' | 'yaw'): HTMLInputElement => h('input', { type: 'text', inputmode: 'decimal', value: f0[k], 'data-testid': `s-edit-${k}`, 'aria-label': t(`admin.starts.field.${k}`) }) as HTMLInputElement;
        const ins = { x: input('x'), y: input('y'), z: input('z'), yaw: input('yaw') };
        const line = h('p', { class: 'muted', role: 'status', 'data-testid': 's-edit-check' });
        const save = h('button', { type: 'submit', class: 'btn small primary', 'data-action': 's-accept-edited', disabled: true }, t('admin.starts.acceptEdited'));
        const cancel = h('button', { type: 'button', class: 'btn small', 'data-action': 's-edit-cancel', onclick: () => { this.editing = null; this.render(); } }, t('admin.starts.cancel'));
        const field = (k: 'x' | 'y' | 'z' | 'yaw'): HTMLElement => h('label', { class: 'field' }, h('span', {}, t(`admin.starts.field.${k}`)), ins[k]);
        const form = h('form', { class: 's-edit', 'data-testid': 's-edit' }, field('x'), field('y'), field('z'), field('yaw'), save, cancel, line);
        const read = (): ReturnType<typeof editedPose> => editedPose({ x: ins.x.value, y: ins.y.value, z: ins.z.value, yaw: ins.yaw.value });
        const check = async (): Promise<void> => {
            const e = read();
            if (!e.ok) {
                line.textContent = t(`admin.starts.issue.${e.issue}`);
                line.className = 'bad';
                save.disabled = true;
                return;
            }
            const hs = this.healthWords(await this.wallsOf(o.scene, o.v), e.p, line);
            save.disabled = this.busy || !(hs === 'ok' || hs === 'no-walls');
            if (save.disabled && !this.busy) line.textContent = `${line.textContent} ${t('admin.starts.brokenFix')}`;
        };
        for (const el of Object.values(ins)) el.addEventListener('input', () => void check());
        form.addEventListener('submit', (ev) => {
            ev.preventDefault();
            const e = read();
            if (!e.ok || save.disabled) return;
            void this.act(() => this.client.accept(o.id, acceptBody(o, e)), t('admin.starts.acceptedDone'));
        });
        void check();
        queueMicrotask(() => ins.x.focus());
        return form;
    }
}
