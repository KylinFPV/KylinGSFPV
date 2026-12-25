// Public candidate: hosted feedback is not configured. No form data are collected or sent.
import { dialogOpen } from '../../devices/keyboard';
import { h, panel } from '../../ui/dom';
import { t } from '../../i18n';
import { q } from '../env';
import type { Feature, FlightContext } from '../context';
import './feedback.css';
export type FeedbackKind = 'bug' | 'idea' | 'drone' | 'coop';
export function openFeedback(ctx: FlightContext, _first: FeedbackKind = 'bug', o: { drone?: string; message?: string; onClose?: () => void } = {}): void {
    if (document.querySelector('.panel.feedback')) return;
    ctx.pause('panel');
    const p = panel(t('fb.title'), () => { p.close(); ctx.resume('panel'); o.onClose?.(); });
    p.root.classList.add('feedback');
    p.body.append(h('p', {}, '公开候选暂未配置反馈服务，请在仓库公开后通过其反馈渠道联系维护者。'), h('p', { lang: 'en' }, 'Feedback is not configured for this candidate. Use the repository feedback channel after it is public.'));
    ctx.ui.append(p.root);
}
export const feedback: Feature = {
    id: 'feedback',
    install(ctx) {
        ctx.menu.add({ id: 'pause.feedback', action: 'feedback.open', labelKey: 'fb.menu', order: 110, section: 'tools', run: () => openFeedback(ctx) });
        // B over the flight; with the pause menu up the menu's item takes it (app/menu.ts)
        ctx.keys.on('feedback.open', (e) => {
            if (e.repeat) return;
            // a second B closes the form it opened (U1); inside a text field B is a letter (the key router)
            const x = ctx.ui.querySelector<HTMLButtonElement>('.panel.feedback .panel-x');
            if (x) x.click();
            else if (!dialogOpen()) openFeedback(ctx);
        });
        // the landing's "Help tune it" (/{lang}/fly/?drone=<id>&open=tune): the Drone physics form, once
        if (q.get('open') === 'tune') openFeedback(ctx, 'drone', { drone: q.get('drone') ?? undefined, onClose: forgetTuneLink });
    }
};

/** The deep link opens the form once: closing it takes ?open=tune out of the address bar (a reload flies on). */
function forgetTuneLink(): void {
    try {
        const u = new URL(location.href);
        if (u.searchParams.get('open') !== 'tune') return;
        u.searchParams.delete('open');
        history.replaceState(history.state, '', u);
    } catch {
        /* no history */
    }
}
