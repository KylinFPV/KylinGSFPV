// The menu registry and the pause menu that shows it (MenuRegistry in context.ts). Features add
// their items; the menu lists them by `order`, shows each item's keys (the keymap, through the
// router) and, while it is up, lets those keys run the item. Since D.2 the menu is the summary
// panel: the summary feature (builtin/summary.ts) hands it the flight's stats and the keymap's
// shortcuts through setSummary, and they show beside the items. The pilot's menu level (app/menu-levels.ts)
// puts the items above it under a collapsed "More (n)"; they stay on the page and their keys keep working.
import { dialogOpen } from '../devices/keyboard';
import { t } from '../i18n';
import { pauseMenu } from '../ui/pause';
import type { SummaryData } from '../ui/summary';
import type { MenuItem, MenuRegistry, PauseReason } from './context';
import { isUserGesture } from './keys';
import { EXPERT_LEVEL, inMore } from './menu-levels';
import type { MenuLevelSource } from './menu-levels';
import type { KeyRouter } from './keys';

export class PauseMenu implements MenuRegistry {
    private list: MenuItem[] = [];
    private closeUi: (() => void) | null = null;
    private unbind: (() => void)[] = [];
    private ui: HTMLElement;
    private keys: KeyRouter;
    private hold: { pause(r: PauseReason): void; resume(r: PauseReason): void };
    private summary: (() => SummaryData | null) | null = null;
    private rows: (() => HTMLElement | null)[] = [];
    private levels: MenuLevelSource;

    constructor(ui: HTMLElement, keys: KeyRouter, hold: { pause(r: PauseReason): void; resume(r: PauseReason): void }, levels: MenuLevelSource = EXPERT_LEVEL) {
        this.ui = ui;
        this.keys = keys;
        this.hold = hold;
        this.levels = levels;
    }

    add(item: MenuItem): () => void {
        if (this.list.some((x) => x.id === item.id)) throw new Error(`menu item ${item.id} added twice`);
        this.list.push(item);
        return () => {
            const i = this.list.indexOf(item);
            if (i >= 0) this.list.splice(i, 1);
        };
    }

    /** What the summary panel shows beside the items, taken each time the menu opens (after its pause). */
    setSummary(source: (() => SummaryData | null) | null): void {
        this.summary = source;
    }

    /** A row of the summary panel above its columns (the scene size, E.7), built each time the menu opens. */
    addRow(make: () => HTMLElement | null): () => void {
        this.rows.push(make);
        return () => {
            const i = this.rows.indexOf(make);
            if (i >= 0) this.rows.splice(i, 1);
        };
    }

    /** The items in menu order (by `order`; equal orders keep the order they were added in). */
    items(): readonly MenuItem[] {
        return [...this.list].sort((a, b) => a.order - b.order);
    }

    get isOpen(): boolean {
        return this.closeUi !== null;
    }

    open(): void {
        // over another dialog (settings, a picker) the menu's Continue would fly under that dialog
        if (this.isOpen || dialogOpen()) return;
        this.hold.pause('menu');
        this.show(null);
    }

    /** Draws the menu (the flight is held already); `focus`: the item that takes the focus, else the first one. */
    private show(focus: string | null): void {
        const items = this.items();
        const level = this.levels.level();
        // items flagged `header` are drawn as buttons beside the panel's close cross, not as list rows
        const listItems = items.filter((it) => !it.header);
        const header = items.filter((it) => it.header && it.enabled?.() !== false).map((it) => ({ id: it.id, label: it.label?.() ?? t(it.labelKey), run: () => this.pick(it, true) }));
        const entries = listItems.map((it) => ({ id: it.id, labelKey: it.labelKey, label: it.label?.(), keys: it.action ? this.keys.caps(it.action) : [], disabled: it.enabled?.() === false, href: it.href?.(), more: inMore(it.id, level) }));
        const rows: HTMLElement[] = [];
        for (const make of this.rows) {
            try { const el = make(); if (el) rows.push(el); } catch (e) { console.error('summary panel row', e); }
        }
        const more = entries.find((e) => e.more)?.id ?? null;
        this.closeUi = pauseMenu(this.ui, entries, (i) => this.pick(listItems[i], true), () => this.close(), this.summary?.() ?? null, rows, { showAll: () => this.showAll(more), focus, header });
        // with the menu up, a key shown beside an item is that item (P / Esc continue, R restarts); so is
        // a radio switch's action (KeyRouter.trigger), which is no user activation
        for (const it of items) if (it.action && this.keys.routes(it.action)) this.unbind.push(this.keys.on(it.action, (_e, source) => this.pick(it, isUserGesture(source))));
    }

    /** "Always show everything": the level becomes expert, and the menu is drawn again with every item in its list. */
    private showAll(focus: string | null): void {
        this.levels.showAll();
        this.dismiss();
        this.show(focus);
    }

    /**
     * Integration car 16 (seam m87-default-page x the pause menu): an item's label or state changed while the menu is up
     * (the on-screen Course on/off pressed beside the open menu): the open menu's labels and disabled states follow, in
     * place, so the focus and the scroll stay where they are. Writes only what changed; nothing when the menu is closed.
     */
    relabel(): void {
        const root = this.closeUi ? this.ui.querySelector('.pause-menu') : null;
        if (!root) return;
        for (const it of this.list) {
            const el = root.querySelector<HTMLElement>(`[data-action="${it.id}"]`);
            if (!el) continue;
            const span = el.querySelector('.pm-label');
            const text = it.label?.();
            if (span && text !== undefined && span.textContent !== text) span.textContent = text;
            const off = it.enabled?.() === false;
            if (el.tagName === 'BUTTON' && (el as HTMLButtonElement).disabled !== off) (el as HTMLButtonElement).disabled = off;
        }
    }

    close(): void {
        if (!this.isOpen) return;
        this.dismiss();
        this.hold.resume('menu');
    }

    private pick(it: MenuItem, gesture: boolean): void {
        if (it.enabled?.() === false) return; // a disabled item's key does nothing either
        this.dismiss();
        it.run(gesture);
        this.hold.resume('menu');
    }

    private dismiss(): void {
        this.closeUi?.();
        this.closeUi = null;
        for (const u of this.unbind.splice(0)) u();
    }
}
