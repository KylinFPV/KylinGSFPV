// Lane m87-exit S2: the dialog before leaving the course editor with unsaved changes (the model: exit-ask.ts).
// Keys: Esc, the cross and a click outside the box answer Stay; Tab / Shift+Tab and the left/right arrows walk the
// buttons; Enter or Space presses the one with the focus (Save has it first: the choice that keeps the work).
import { t } from '../../i18n';
import { EXIT_BUTTONS, EXIT_KEYS, exitAskKey } from './exit-ask';
import type { ExitChoice } from './exit-ask';
import './parts/life.css';

/** the dialog open now */
let open: { answer: (c: ExitChoice) => void } | null = null;

/** the dialog is open: it takes the keys itself (the editor's key listener passes them) */
export function exitAskOpen(): boolean {
    return open !== null;
}

/** shows the question; a second call while one is open answers the first Stay */
export function askExit(parent: HTMLElement = document.body): Promise<ExitChoice> {
    open?.answer('stay');
    return new Promise<ExitChoice>((resolve) => {
        const back = document.createElement('div');
        back.className = 'life-ask-back interactive ce-exit-ask';
        const box = document.createElement('div');
        box.className = 'life-ask';
        box.setAttribute('role', 'alertdialog');
        box.setAttribute('aria-modal', 'true');
        const title = document.createElement('h2');
        title.id = 'ce-exit-title';
        title.textContent = t(EXIT_KEYS.title);
        const body = document.createElement('p');
        body.id = 'ce-exit-body';
        body.textContent = t(EXIT_KEYS.body);
        box.setAttribute('aria-labelledby', title.id);
        box.setAttribute('aria-describedby', body.id);
        const cross = document.createElement('button');
        cross.type = 'button';
        cross.className = 'life-ask-x';
        cross.dataset.exit = 'close';
        cross.setAttribute('aria-label', t(EXIT_KEYS.close));
        cross.textContent = '×';
        const row = document.createElement('div');
        row.className = 'life-ask-row';
        const buttons = EXIT_BUTTONS.map((c) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.dataset.exit = c;
            if (c === 'leave') b.className = 'life-ask-yes';
            b.textContent = t(EXIT_KEYS[c]);
            b.addEventListener('click', () => answer(c));
            return b;
        });
        row.append(...buttons);
        box.append(cross, title, body, row);
        back.append(box);
        // the editor's keys (Delete, Ctrl+Z, W A S D, Esc ...) do nothing while the question is open
        const onKey = (e: KeyboardEvent): void => {
            const step = exitAskKey(e.code, e.shiftKey, buttons.indexOf(document.activeElement as HTMLButtonElement));
            e.stopImmediatePropagation();
            if (step.kind === 'press') {
                // Enter or Space on the cross or nothing focused: Stay (the browser clicks a focused button itself)
                if (!buttons.includes(document.activeElement as HTMLButtonElement)) { e.preventDefault(); answer('stay'); }
                return;
            }
            e.preventDefault();
            if (step.kind === 'answer') answer(step.choice);
            else if (step.kind === 'focus') buttons[step.index]?.focus();
        };
        const answer = (c: ExitChoice): void => {
            if (open !== me) return;
            open = null;
            window.removeEventListener('keydown', onKey, true);
            back.remove();
            resolve(c);
        };
        const me = { answer };
        open = me;
        cross.addEventListener('click', () => answer('stay'));
        back.addEventListener('pointerdown', (e) => { if (e.target === back) answer('stay'); });
        window.addEventListener('keydown', onKey, true);
        parent.append(back);
        buttons[EXIT_BUTTONS.indexOf('save')]?.focus();
    });
}
