// Manual skybox selection: overrides the currently open scene until it is switched.
import { h, panel } from '../../ui/dom';
import { t } from '../../i18n';
import type { Feature, FlightContext } from '../context';
import './skybox.css';

const PRESETS: ReadonlyArray<{ id: string; file: string; labelKey: string }> = [
    { id: 'partly-cloudy', file: 'skyboxes/partly_cloudy.webp', labelKey: 'skybox.preset.partlyCloudy' },
    { id: 'sunset', file: 'skyboxes/sunset.webp', labelKey: 'skybox.preset.sunset' }
];

function openSkybox(ctx: FlightContext): void {
    const r = ctx.renderer;
    ctx.pause('panel');
    const p = panel(t('skybox.title'), () => { p.close(); ctx.resume('panel'); });
    const status = h('p', { class: 'skybox-status muted', role: 'status', 'aria-live': 'polite' });
    const err = h('p', { class: 'skybox-error', role: 'alert' });
    const range = h('input', { type: 'range', id: 'sky-intensity', min: 0, max: 3, step: 0.05, value: r.skyboxIntensity, 'data-action': 'skybox-intensity' }) as HTMLInputElement;
    const out = h('output', { class: 'skybox-out', for: 'sky-intensity' });
    const clear = h('button', { type: 'button', class: 'btn block', 'data-action': 'skybox-clear', onclick: () => { r.clearSkybox(); paint(); } }, t('skybox.clear')) as HTMLButtonElement;
    const fileInput = h('input', { type: 'file', accept: '.hdr,.webp,.png,.jpg,.jpeg,image/*', hidden: true, 'data-testid': 'skybox-file-input' }) as HTMLInputElement;
    const pick = h('button', { type: 'button', class: 'btn primary', 'data-action': 'skybox-pick', onclick: () => fileInput.click() }, t('skybox.loadFile')) as HTMLButtonElement;
    const presetBtns = PRESETS.map((pr) => h('button', {
        type: 'button', class: 'btn', 'data-action': `skybox-preset-${pr.id}`, 'data-preset': pr.id,
        onclick: () => void run(() => r.setSkyboxFromUrl(`${import.meta.env.BASE_URL}${pr.file}`, t(pr.labelKey)))
    }, t(pr.labelKey)) as HTMLButtonElement);
    let busy = false;
    const paint = (): void => {
        const label = r.skyboxLabel;
        status.textContent = label ? t('skybox.current', { name: label }) : t('skybox.none');
        clear.disabled = busy || !r.hasSkybox;
        pick.disabled = busy;
        for (const b of presetBtns) b.disabled = busy;
        range.value = String(r.skyboxIntensity);
        out.textContent = r.skyboxIntensity.toFixed(2);
    };
    async function run(job: () => Promise<void>): Promise<void> {
        if (busy) return;
        busy = true;
        err.textContent = '';
        status.textContent = t('skybox.loading');
        paint();
        try {
            await job();
        } catch (e) {
            err.textContent = t('skybox.failed', { msg: String((e as Error)?.message ?? e) });
            console.warn('skybox', e);
            busy = false;
            paint();
            return;
        }
        busy = false;
        paint();
    }
    fileInput.addEventListener('change', () => {
        const f = fileInput.files?.[0];
        fileInput.value = '';
        if (f) void run(() => r.setSkyboxFromBlob(f, f.name));
    });
    range.addEventListener('input', () => {
        r.setSkyboxIntensity(Number(range.value));
        out.textContent = r.skyboxIntensity.toFixed(2);
    });
    p.body.append(
        h('p', { class: 'muted' }, t('skybox.explain')),
        h('div', { class: 'skybox-row' }, ...presetBtns),
        h('div', { class: 'skybox-row' }, pick, fileInput),
        h('label', { class: 'skybox-label', for: 'sky-intensity' }, t('skybox.intensity')),
        h('div', { class: 'skybox-row' }, range, out),
        clear,
        err,
        status
    );
    ctx.ui.append(p.root);
    paint();
}

export const skybox: Feature = {
    id: 'skybox',
    install(ctx) {
        ctx.menu.add({ id: 'pause.skybox', action: null, labelKey: 'skybox.menu', order: 102, section: 'tools', run: () => openSkybox(ctx) });
    }
};
