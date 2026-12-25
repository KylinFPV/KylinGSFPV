// The edit mode's top bar (lane editor3, stage E3, docs/wip/editor3.md "The design", Top bar): Add gate, Undo, Redo, Exit
// and one line that says what to do now (click a gate, click the place for a new one, or arm the controller to fly the
// course). The buttons run the same key rows as the keyboard (keys.ts); Add arms the next click on the scene. It needs
// the cursor, as the editor's window.
import { t } from '../../i18n';
import type { KeyPress } from './keys';
import { LINE_FULL_PX, TOP_BUTTONS, barBeside, barUnder, rowUnderBar } from './bar-place';
import { layoutTopRow } from '../../ui/top-row';
import { LineHold } from './line-hold';
import type { MenuItem } from './seam';
import './parts/life.css';

/** int4: the narrowest the editor window may be beside the top bar on a small view (CSS px); with less room it starts
 * under the bar. The window's widest row (a course row's name and its buttons) still reads at 260 px. */
export const BESIDE_MIN = 260;

export interface TopBarHost {
    key(press: KeyPress): void;
    /** Add gate pressed: the next click on the scene puts a gate (pressed again: no more) */
    add(): void;
    /** lane edit4b (E5): Fly the course pressed (true), or Back to editing while flying (false) */
    fly(on: boolean): void;
    /** lane edit4b: the items of a top bar menu as they are now (the parts fill them through the editor seam) */
    menu(id: 'course'): readonly MenuItem[];
    /** fix-n-save: a line the bar cut to two rows (an ellipsis) that is not a refusal (a refusal is told there already):
     * the page says it whole in the Messages list, once per text */
    cut?(text: string): void;
}

export class TopBar {
    readonly root: HTMLElement;
    private readonly line: HTMLElement;
    private readonly addBtn: HTMLButtonElement | null = null;
    private readonly flyBtn: HTMLButtonElement | null = null;
    private readonly courseBtn: HTMLButtonElement | null = null;
    private readonly host: TopBarHost;
    private isFlying = false;
    /** the open menu (one at a time) and its closing */
    private openMenu: { el: HTMLElement; close: () => void } | null = null;
    private readonly hold: LineHold;
    private isAdding = false;
    /** train 3 I2 (D6): the pilot's next key or press after a refusal clears it (a modifier alone or a held key's repeat is no action) */
    private readonly onAct = (e: Event): void => {
        if (e instanceof KeyboardEvent && (e.repeat || /^(Shift|Control|Alt|Meta)/.test(e.code))) return;
        this.hold.acted(e.timeStamp);
    };

    constructor(ui: HTMLElement, host: TopBarHost) {
        const root = document.createElement('div');
        root.className = 'ce-topbar interactive';
        root.setAttribute('role', 'toolbar');
        root.setAttribute('aria-label', t('course.edit.title'));
        for (const b of TOP_BUTTONS) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ce-tb';
            btn.dataset.top = b.id;
            btn.textContent = t(b.labelKey);
            const press = b.press;
            btn.addEventListener('click', () => {
                btn.blur();
                if (press === 'add') host.add();
                else if (press === 'fly') host.fly(!this.isFlying);
                else if (press === 'course') this.toggleMenu();
                else host.key(press);
            });
            if (press === 'add') this.addBtn = btn;
            if (press === 'fly') this.flyBtn = btn;
            if (press === 'course') {
                this.courseBtn = btn;
                btn.setAttribute('aria-haspopup', 'menu');
                btn.setAttribute('aria-expanded', 'false');
            }
            root.append(btn);
        }
        const line = document.createElement('span');
        line.className = 'ce-tb-line';
        root.append(line);
        ui.append(root);
        this.root = root;
        this.host = host;
        this.line = line;
        this.hold = new LineHold((text, refused) => {
            this.setLine(text ?? t(this.isAdding ? 'course.edit.bar.addHint' : 'course.edit.flyHint'), refused);
            this.line.classList.toggle('refused', refused);
        });
        window.addEventListener('keydown', this.onAct, true);
        // lane editfix E2: a press clears a held line when it is let go, not when it goes down: the line's new width moved
        // the centred buttons between down and up, and the second Exit press landed on the bar (E1 cause 2)
        window.addEventListener('pointerup', this.onAct, true);
        window.addEventListener('resize', this.place);
        this.ui = ui;
        if (typeof ResizeObserver !== 'undefined') this.watch = new ResizeObserver(() => this.place());
        this.adding(false);
        this.place();
        requestAnimationFrame(() => this.place());
    }

    private readonly ui: HTMLElement;
    private readonly watch: ResizeObserver | null = null;
    private watched: Element[] = [];
    /** train 3 I2 (D7): on a view lower than 500 px the bar goes under the scene credit and the Walls chip's summary, so it
     * covers neither: their lowest bottom edge (page px) is written to --ce-below, used by editor.css (max-height: 500px) */
    private readonly place = (): void => {
        // int4: the bar itself is watched too (its width follows the language and Fly / Back to editing)
        const osd = this.ui.querySelector<HTMLElement>('.osd.tl');
        // fix-editor-bar run 2: the OSD line and the top row are watched for their size only (the bar keeps right of the line;
        // a row that wraps on an upright phone moves the bar, and the window measured from the bar's bottom)
        const topRow = this.ui.querySelector<HTMLElement>(':scope > .top-actions');
        const parts = [...this.ui.querySelectorAll('.attribution, [data-testid="walls-box"]'), this.root, ...(osd ? [osd] : []), ...(topRow ? [topRow] : [])];
        if (this.watch && (parts.length !== this.watched.length || parts.some((p, i) => p !== this.watched[i]))) {
            this.watch.disconnect();
            for (const p of parts) this.watch.observe(p);
            this.watched = parts;
        }
        let below = 0;
        for (const p of parts) {
            // the bar is watched for its size only: its own bottom must not push it down (it walked to mid-view at 844x390)
            if (p === this.root || p === osd || p === topRow) continue;
            const r = p.getBoundingClientRect();
            if (r.height > 0 && r.top < window.innerHeight / 2) below = Math.max(below, r.bottom);
        }
        this.root.style.setProperty('--ce-below', `${Math.round(below + 4)}px`);
        // int4 (the seam of edit4b's longer bar and the window, found by edit4a's 844x390 step): on a view narrower than 900 px
        // or lower than 500 px the bar reaches past the window's left edge. The window stays at the top right, narrowed to the
        // room right of the bar (--ce-beside); only when less than BESIDE_MIN is left does it start under the bar
        // (--ce-topbar-bottom). Under the bar always (30ae9183) put the window over the view's middle, where the gates of a
        // framed course lie, and over edit4c's Add list when the Walls chip had pushed the bar down (int4 S2, 844x390).
        // the window is anchored by its right edge (editor.css: 64 px in on a low view, left of the sound button), so the
        // room is measured from that edge, which its width does not move
        const bar = this.clearSides(osd);
        // fix-editor-bar: the page's top-row buttons go under the bar when it reaches into their columns (bar-place.ts)
        const row = this.ui.querySelector<HTMLElement>(':scope > .top-actions');
        const rowBox = row && row.offsetParent !== null ? row.getBoundingClientRect() : null;
        const under = rowBox ? rowUnderBar(bar, rowBox) : null;
        this.moveRow(row, under === null ? null : under - this.ui.getBoundingClientRect().top);
        // fix-editor-bar run 2: measured again, as moveRow's layoutTopRow may write a new --top-row-bottom, which moves the bar
        // on a phone (390x844: the window began at the bar's old bottom and lay under its buttons)
        const now = this.root.getBoundingClientRect();
        const win = this.ui.querySelector('.course-editor')?.getBoundingClientRect();
        const room = Math.floor((win && win.width > 0 ? win.right : window.innerWidth - 8) - now.right - 8);
        if (now.height > 0 && room < BESIDE_MIN) {
            this.ui.style.setProperty('--ce-topbar-bottom', `${Math.round(now.bottom)}px`);
            this.ui.style.removeProperty('--ce-beside');
        } else {
            this.ui.style.removeProperty('--ce-topbar-bottom');
            if (now.height > 0) this.ui.style.setProperty('--ce-beside', `${room}px`);
            else this.ui.style.removeProperty('--ce-beside');
        }
    };

    /** fix-editor-bar run 2: the bar keeps clear of the OSD mode line on a wide view (centred, editor.css --ce-shift and
     * --ce-line-w: bar-place.ts barBeside) and of the lone sound button on a phone or a low view (under the top row,
     * .ce-under-speaker: barUnder). Each is measured from the bar as the CSS lays it without that var; returns the bar's edges. */
    private clearSides(osd: HTMLElement | null): DOMRect {
        const phone = window.matchMedia('(max-width: 900px), (max-height: 500px)').matches;
        const line = this.root.querySelector<HTMLElement>('.ce-tb-line');
        let bar = this.root.getBoundingClientRect();
        if (!phone && bar.height > 0) {
            const lineW = line ? line.getBoundingClientRect().width : 0;
            const fullW = bar.width - lineW + (lineW > 0 ? LINE_FULL_PX : 0);
            const o = osd && osd.offsetParent !== null ? osd.getBoundingClientRect() : null;
            const side = barBeside(window.innerWidth, fullW, bar.top, bar.bottom, o);
            this.setVar('--ce-shift', side.shift > 0 ? `${side.shift}px` : null);
            this.setVar('--ce-line-w', lineW > 0 && side.line < LINE_FULL_PX ? `${side.line}px` : null);
        } else {
            this.setVar('--ce-shift', null);
            this.setVar('--ce-line-w', null);
        }
        const speaker = this.ui.querySelector<HTMLElement>(':scope > .top-actions .speaker');
        const lone = phone && speaker && speaker.getClientRects().length > 0 && getComputedStyle(speaker).position === 'fixed'; // a fixed box has no offsetParent
        bar = this.root.getBoundingClientRect();
        const under = !!lone && barUnder(bar, speaker.getBoundingClientRect()) !== null;
        if (this.root.classList.contains('ce-under-speaker') !== under) this.root.classList.toggle('ce-under-speaker', under);
        return this.root.getBoundingClientRect();
    }

    private setVar(name: string, v: string | null): void {
        if (v === null) this.root.style.removeProperty(name);
        else this.root.style.setProperty(name, v);
    }

    /** fix-editor-bar: the top row's top under the bar (#ui.ce-row-under, --ce-row-top: editor.css), or back (null). The row's
     * edges are measured again at once (ui/top-row.ts writes --top-row-bottom, which the editor's window and the left
     * gutter read) and when its eased way back ends (fly.css transition) */
    private moveRow(row: HTMLElement | null, top: number | null): void {
        const v = top === null ? '' : `${Math.round(top)}px`;
        if (this.ui.classList.contains('ce-row-under') === (top !== null) && this.ui.style.getPropertyValue('--ce-row-top') === v) return;
        if (top === null) this.ui.style.removeProperty('--ce-row-top');
        else this.ui.style.setProperty('--ce-row-top', v);
        this.ui.classList.toggle('ce-row-under', top !== null);
        layoutTopRow(this.ui);
        row?.addEventListener('transitionend', () => layoutTopRow(this.ui), { once: true });
    }

    /** the texts already said whole in the Messages list (host.cut), each once */
    private readonly cutSaid = new Set<string>();

    /** lane n-save: 16 px; fix-n-save: at most two rows of 420 px, a longer text ends with an ellipsis (editor.css), so the
     * bar never reaches the centres of the page's top-row buttons. The full text is in its title, and a cut text that is
     * not a refusal (refusals are in the Messages list already, course.ts say) goes there through host.cut */
    private setLine(text: string, refused = false): void {
        this.line.textContent = text;
        this.line.title = text;
        // int4 car 18 (editor-bar-overlap at 1280x720, en: measured in the frame the held 'Editor open' gave way to the
        // two-row hint): a line of another row count changes the bar's height; the bar and the top row under it are placed
        // in this task, not one frame later by the ResizeObserver, so the bar never lies over the row's buttons
        this.place();
        if (refused || this.cutSaid.has(text) || !(this.line.scrollHeight > this.line.clientHeight + 1)) return;
        this.cutSaid.add(text);
        this.host.cut?.(text);
    }

    /** Add gate is armed: the button stays pressed and the line says where to click */
    adding(on: boolean): void {
        this.isAdding = on;
        this.addBtn?.setAttribute('aria-pressed', on ? 'true' : 'false');
        this.hold.reset();
        this.line.classList.remove('refused');
        this.setLine(t(on ? 'course.edit.bar.addHint' : 'course.edit.flyHint'));
    }

    /** lane editor3 H1: the window opens closed, so what an edit did (or why it did not) is said on the bar's line for a while */
    tell(text: string, refused: boolean, stay: boolean = refused): void {
        // I2 (D6): a refusal (and a calm note, `stay`) stays until the pilot's next action (line-hold.ts), what an edit did for DONE_MS
        this.hold.tell(text, refused, performance.now(), stay);
    }

    /** whether the Course menu is open (the editor's keys wait while it is: keys.ts KeyAt.overlay) */
    menuOpen(): boolean {
        return this.openMenu !== null;
    }

    /** lane edit4b: the Course menu under its button, its own 44 px cross; Esc, the cross, a click outside or an item close it */
    toggleMenu(): void {
        if (this.openMenu) return this.openMenu.close();
        const btn = this.courseBtn;
        if (!btn) return;
        const el = document.createElement('div');
        el.className = 'ce-menu interactive';
        el.setAttribute('role', 'menu');
        el.dataset.menu = 'course';
        const x = document.createElement('button');
        x.type = 'button';
        x.className = 'ce-menu-x';
        x.dataset.item = 'close';
        x.setAttribute('aria-label', t('course.life.ask.close'));
        x.textContent = '×';
        el.append(x);
        for (const it of this.host.menu('course')) {
            const b = document.createElement('button');
            b.type = 'button';
            b.setAttribute('role', 'menuitem');
            b.dataset.item = it.id;
            b.textContent = t(it.labelKey);
            b.addEventListener('click', () => { close(); it.run(); });
            el.append(b);
        }
        const onKey = (e: KeyboardEvent): void => {
            if (e.code !== 'Escape') return;
            e.preventDefault();
            e.stopImmediatePropagation();
            close();
        };
        const onDown = (e: PointerEvent): void => {
            if (!(e.target instanceof Node) || el.contains(e.target) || btn.contains(e.target)) return;
            close();
        };
        const close = (): void => {
            if (this.openMenu?.el !== el) return;
            this.openMenu = null;
            el.remove();
            btn.setAttribute('aria-expanded', 'false');
            window.removeEventListener('keydown', onKey, true);
            window.removeEventListener('pointerdown', onDown, true);
        };
        x.addEventListener('click', close);
        this.openMenu = { el, close };
        btn.setAttribute('aria-expanded', 'true');
        window.addEventListener('keydown', onKey, true);
        window.addEventListener('pointerdown', onDown, true);
        this.ui.append(el);
        // under the button, inside the view (1366x768 and 844x390 alike)
        const r = btn.getBoundingClientRect();
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        el.style.left = `${Math.round(Math.max(8, Math.min(r.left, window.innerWidth - w - 8)))}px`;
        el.style.top = `${Math.round(Math.max(8, Math.min(r.bottom + 4, window.innerHeight - h - 8)))}px`;
        (el.querySelector('[role="menuitem"]') as HTMLElement | null)?.focus();
    }

    /** the drone flies: the bar steps aside but for Back to editing and Exit (the line says how to come back) */
    flying(on: boolean): void {
        this.isFlying = on;
        this.openMenu?.close();
        if (this.flyBtn) this.flyBtn.textContent = t(on ? 'course.edit.bar.back' : 'course.edit.bar.fly');
        this.root.classList.toggle('flying', on);
        this.place();
        this.hold.reset();
        this.line.classList.remove('refused');
        this.setLine(t(on ? 'course.edit.flying' : 'course.edit.flyHint'));
    }

    destroy(): void {
        this.openMenu?.close();
        this.hold.stop();
        window.removeEventListener('keydown', this.onAct, true);
        window.removeEventListener('pointerup', this.onAct, true);
        window.removeEventListener('resize', this.place);
        this.watch?.disconnect();
        this.ui.style.removeProperty('--ce-topbar-bottom');
        this.ui.style.removeProperty('--ce-beside');
        this.root.remove();
        this.moveRow(this.ui.querySelector<HTMLElement>(':scope > .top-actions'), null);
    }
}
