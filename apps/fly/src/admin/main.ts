// The owner's admin page, /admin/ (static; every byte of data comes from /api/admin/*, behind his
// password, see apps/api/admin.py). Sign in, then five tabs: Scenes (the picker's catalogue: order,
// Featured, hidden, collections, publish and undo), Drawing (v0.10: what each class of device draws with
// by default, and every scene's own drawing entry; the same draft, publish and history as Scenes: drawing-tab.ts),
// Ideas (pilots' ideas and bugs and the owner's notes
// as a kanban, in sync with the landing's roadmap: ideas/tab.ts), Outreach (how the simulator's posts in
// Facebook groups are doing, a read-only window on the vault's snapshot: outreach/tab.ts) and Recordings (v0.12: what pilots of
// Fly by Sound chose to send, with each channel's state, the download, a resend and the deletion on request: sessions/tab.ts) and
// Tracks (train 2: the courses saved for everyone per scene: hide, rename, delete, versions, votes, open in the editor: tracks/tab.ts) and
// Starts (car 14: the starts pilots offered per scan, accepted into the catalogue draft, rejected or corrected; its count of unreviewed
// offers on the tab: starts/tab.ts).
import { h, clear } from '../ui/dom';
import { t } from './i18n';
import { AdminClient } from './api';
import { ScenesTab } from './scenes-tab';
import { DrawingTab } from './drawing-tab';
import { IdeasTab } from './ideas/tab';
import { OutreachTab } from './outreach/tab';
import { SessionsTab } from './sessions/tab';
import { TracksTab } from './tracks/tab';
import { StartsTab } from './starts/tab';
import { tabLabel } from './starts/model';
import type { StartsState } from './starts/model';

const root = document.getElementById('admin')!;
const api = new AdminClient();
const note = h('p', { class: 'note', role: 'status', 'aria-live': 'polite' });
let current: ScenesTab | DrawingTab | IdeasTab | OutreachTab | SessionsTab | TracksTab | StartsTab | null = null;
document.title = t('admin.title');

function say(msg: string, bad = false): void {
    note.textContent = msg;
    note.className = `note${bad ? ' bad' : ''}`;
}

function login(message = '', disabled = false): void {
    current = null;
    clear(root);
    const pw = h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true, 'data-testid': 'password', disabled }) as HTMLInputElement;
    const go = h('button', { type: 'submit', class: 'btn primary', disabled }, t('admin.login.go'));
    const err = h('p', { class: 'bad', role: 'alert' }, message);
    const form = h('form', { class: 'login card' }, h('h1', {}, t('admin.title')), h('label', { class: 'field' }, h('span', {}, t('admin.login.password')), pw), go, err);
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        go.disabled = true;
        const r = await api.login(pw.value);
        pw.value = '';
        go.disabled = false;
        if (r.ok) return shell();
        err.textContent = r.why === 'locked' ? t('admin.login.locked', { min: Math.max(1, Math.ceil((r.retryAfter ?? 60) / 60)) })
            : r.why === 'disabled' ? t('admin.login.disabled') : r.why === 'password' ? t('admin.login.wrong') : t('admin.error.network');
        pw.focus();
    });
    root.append(form);
    pw.focus();
}

function shell(): void {
    clear(root);
    const body = h('div', {});
    const tabs = h('nav', { class: 'tabs', role: 'tablist' });
    type TabName = 'scenes' | 'drawing' | 'ideas' | 'outreach' | 'sessions' | 'tracks' | 'starts';
    /** the Starts tab's words carry the count of unreviewed offers (decision 4) */
    const startsCount = (n: number): void => {
        const b = tabs.querySelector<HTMLButtonElement>('button[data-tab="starts"]');
        if (b) b.textContent = tabLabel(t(`admin.tab.${b.dataset.tab}`), n);
    };
    const open = async (which: TabName): Promise<void> => {
        for (const b of tabs.querySelectorAll('button')) b.setAttribute('aria-selected', String(b.dataset.tab === which));
        await current?.flush();
        const tab = which === 'scenes' ? new ScenesTab(api, say) : which === 'drawing' ? new DrawingTab(api, say) : which === 'ideas' ? new IdeasTab(api, say) : which === 'outreach' ? new OutreachTab(api, say) : which === 'tracks' ? new TracksTab(api, say) : which === 'starts' ? new StartsTab(api, say, startsCount, () => void open('scenes')) : new SessionsTab(api, say);
        current = tab;
        clear(body);
        body.append(tab.root);
        say('');
        try {
            await tab.load();
        } catch (e) {
            say(e instanceof Error ? e.message : String(e), true);
        }
    };
    for (const k of ['scenes', 'drawing', 'ideas', 'outreach', 'sessions', 'tracks', 'starts'] as const) {
        tabs.append(h('button', { type: 'button', role: 'tab', class: 'tab', 'data-tab': k, onclick: () => void open(k) }, t(`admin.tab.${k}`)));
    }
    const out = h('button', { type: 'button', class: 'btn', 'data-action': 'logout', onclick: async () => { await current?.flush(); await api.logout().catch(() => undefined); login(); } }, t('admin.logout'));
    root.append(h('header', { class: 'top' }, h('h1', {}, t('admin.title')), tabs, out), note, body);
    void open('scenes');
    void api.get<StartsState>('starts').then((st) => startsCount(st.unreviewed)).catch(() => undefined);
}

api.onLoggedOut = () => login(t('admin.error.session'));
void api.resume().then((s) => (s === true ? shell() : login(s === 'disabled' ? t('admin.login.disabled') : '', s === 'disabled')));
