// The Scenes tab's 'Default course' row (lane m87-default-admin): a drop-down with 'None' and every course pilots see on this scene
// (the admin's own and pilots'), each as title, who made it, date and number of gates, and a link 'open' that shows the chosen course
// on the simulator's page in a new tab. Picking one writes the scene's `defaultCourse` into the draft (the tab saves it after a short
// pause); Publish makes it live like any scene field. The list and the draft edit: tracks/default-course.ts.
import type { CatalogScene } from '@gsfpv/scenes';
import { h } from '../ui/dom';
import { locale, t } from './i18n';
import type { AdminClient } from './api';
import { ApiError } from './api';
import { TracksAdminClient } from './tracks/api';
import { courseLink, defaultCourseOptions, selectedDefault, setDefault } from './tracks/default-course';
import type { DefaultCourseOption, WithDefaultCourse } from './tracks/default-course';

function day(iso: string): string {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '-' : d.toLocaleDateString(locale, { year: 'numeric', month: '2-digit', day: '2-digit' });
}

/** One option's words: title, who made it, date, gates. */
export function optionText(o: DefaultCourseOption): string {
    const who = o.name ? t('admin.defaultCourse.byPilot', { name: o.name }) : t(`admin.defaultCourse.by.${o.author}`);
    return t('admin.defaultCourse.option', { title: o.title, who, date: day(o.created), gates: o.gates });
}

export function defaultCoursePicker(s: CatalogScene, api: AdminClient, changed: () => void): HTMLElement {
    const entry = s as CatalogScene & WithDefaultCourse;
    const pick = h('select', { 'data-field': 'defaultCourse', 'aria-label': t('admin.defaultCourse.label'), disabled: true }) as HTMLSelectElement;
    pick.append(h('option', { value: '' }, t('admin.defaultCourse.loading')));
    const open = h('a', { class: 'btn small', target: '_blank', rel: 'noopener', 'data-action': 'default-course-open', hidden: true }, t('admin.defaultCourse.open')) as HTMLAnchorElement;
    const note = h('p', { class: 'muted', 'data-testid': 'default-course-note' });
    const showOpen = (): void => {
        open.hidden = pick.value === '';
        if (pick.value) open.href = courseLink(locale, s.id, pick.value);
    };
    pick.addEventListener('change', () => {
        setDefault(entry, pick.value);
        showOpen();
        note.textContent = t('admin.defaultCourse.publishNote');
        changed();
    });
    void new TracksAdminClient(api).rows(s.id).then((got) => {
        const options = defaultCourseOptions(got.tracks ?? []);
        pick.replaceChildren(h('option', { value: '' }, t('admin.defaultCourse.none')), ...options.map((o) => h('option', { value: o.id }, optionText(o))));
        pick.value = selectedDefault(options, entry.defaultCourse);
        pick.disabled = false;
        showOpen();
        if (entry.defaultCourse && pick.value === '') note.textContent = t('admin.defaultCourse.gone', { id: entry.defaultCourse });
        else if (options.length === 0) note.textContent = t('admin.defaultCourse.empty');
    }).catch((e: unknown) => {
        const why = e instanceof ApiError ? e.reason || `http-${e.status}` : e instanceof Error ? e.message : String(e);
        pick.replaceChildren(h('option', { value: '' }, t('admin.defaultCourse.none')));
        note.textContent = t('admin.defaultCourse.failed', { why });
        note.classList.add('bad');
    });
    return h('div', { class: 'default-course', 'data-testid': 'default-course' },
        h('label', { class: 'field' }, h('span', {}, t('admin.defaultCourse.label')), h('span', { class: 'toolbar' }, pick, open)),
        note
    );
}
