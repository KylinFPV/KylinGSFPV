// Framing mode's custom 3D objects (取景模式 → 3D 物体): a right-side panel that places simple
// reference solids on the scan surface (or at the view centre), selects/drags them, edits name,
// position/rotation/scale, colour and opacity, duplicates/deletes/clears, hides them, and imports or
// exports the KylinGSstage-compatible objects CSV. Objects live in the scan's own coordinate frame
// (packages/render-pc/src/scene-objects.ts), so the same CSV gives the same position and size in
// KylinGSstage and KylinGSFPV, and they render through the scan's fisheye lens at FOV > 120°.
import { OBJECT_PALETTE, OBJECT_TYPES, objectsToCsv, parseObjectsCsv } from '@gsfpv/render-pc';
import type { ObjectType, SceneObject } from '@gsfpv/render-pc';
import { h, clear } from '../../ui/dom';
import { t } from '../../i18n';
import type { FlightContext } from '../context';
import { createObjectGizmo } from './object-gizmo';
import type { GizmoMode } from './object-gizmo';
import './framing-objects.css';
import type {} from '../test-hook';

declare module '../test-hook' {
    interface TestHook {
        /** framing mode 3D objects (app/builtin/framing-objects.ts): the panel state, records, CSV and placement probes */
        objects?: () => Record<string, unknown>;
    }
}

const STORE_PREFIX = 'kylingsfpv.objects.v1.';
const HISTORY_MAX = 100;

export interface FramingObjectsController {
    readonly button: HTMLButtonElement;
    readonly panel: HTMLElement;
    readonly active: boolean;
    readonly open: boolean;
    enter(): void;
    leave(): void;
    toggle(): void;
    handleKey(e: KeyboardEvent): boolean;
    pointerDown(e: PointerEvent): boolean;
    pointerMove(e: PointerEvent): boolean;
    pointerUp(e: PointerEvent): boolean;
    pointerCancel(e: PointerEvent): void;
    /** test hook view */
    hook(): Record<string, unknown>;
}

function sceneStoreKey(ctx: FlightContext): string {
    return STORE_PREFIX + ctx.scene.id;
}

function isTyping(): boolean {
    const a = document.activeElement as HTMLElement | null;
    if (!a) return false;
    const tag = a.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || a.isContentEditable === true;
}

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export function createFramingObjects(ctx: FlightContext): FramingObjectsController {
    const manager = ctx.renderer.objects;
    let active = false;
    let open = false;
    let placing = false;
    let placeColor = OBJECT_PALETTE[0];
    let placeType: ObjectType = 'box';
    let loadingStored = false;
    let editorForId: string | null | undefined = undefined;
    let gizmoMode: GizmoMode = 'translate';
    let uniformScale = false;
    let gizmoDragPushed = false;
    let drag: {
        id: string; pointerId: number; plane: [number, number, number]; normal: [number, number, number];
        startHit: { x: number; y: number; z: number }; startPos: [number, number, number]; pushed: boolean;
    } | null = null;
    let placePending: { pointerId: number; x: number; y: number; moved: boolean } | null = null;
    const past: SceneObject[][] = [];
    const future: SceneObject[][] = [];

    // ---- gizmo overlay (selected object's wireframe, axis handles and view helpers) ----
    const gizmo = createObjectGizmo({
        parent: ctx.ui,
        getSelected: () => manager.selected,
        getMode: () => gizmoMode,
        getUniform: () => uniformScale,
        // the lens is rectilinear up to 120 degrees; the fisheye projection distorts screen maths, so hide the handles there
        isShown: () => active && manager.isVisible && ctx.renderer.fisheye <= 0,
        project: (x, y, z) => manager.projectRaw(x, y, z),
        getCameraPos: () => manager.cameraPositionRaw(),
        rayFromClient: (clientX, clientY) => {
            const r = ctx.canvas.getBoundingClientRect();
            const ray = manager.rayRaw((clientX - r.left) / Math.max(1, r.width), (clientY - r.top) / Math.max(1, r.height));
            return ray ? {
                origin: { x: ray.origin.x, y: ray.origin.y, z: ray.origin.z },
                dir: { x: ray.dir.x, y: ray.dir.y, z: ray.dir.z }
            } : null;
        },
        getViewMatrix: () => ctx.renderer.camera.camera?.viewMatrix.data ?? null,
        getFovDeg: () => ctx.renderer.camera.camera?.fov ?? 65,
        onDrag: (patch) => {
            const id = manager.selectedIdValue;
            if (!id) return;
            if (!gizmoDragPushed) { pushHistory(); gizmoDragPushed = true; }
            manager.update(id, patch, { persist: false });
        },
        onCommit: () => {
            if (!gizmoDragPushed) return;
            gizmoDragPushed = false;
            manager.commit();
        },
        onCursor: (state) => {
            document.body.classList.toggle('fg-hover', state === 'hover');
            document.body.classList.toggle('fg-drag', state === 'drag');
        }
    });

    // ---- DOM ----
    const button = h('button', { type: 'button', class: 'btn frame-obj-btn', 'data-action': 'framing-objects', 'aria-pressed': 'false', 'aria-expanded': 'false', onclick: () => toggle() }, t('framing.objects')) as HTMLButtonElement;
    const list = h('ol', { class: 'fo-list', 'data-testid': 'obj-list' });
    const editor = h('div', { class: 'fo-editor', hidden: true, 'data-testid': 'obj-editor' });
    const status = h('p', { class: 'fo-status', role: 'status', 'aria-live': 'polite', 'data-testid': 'obj-status' });
    const typeSelect = h('select', { class: 'fo-select', 'data-testid': 'obj-type', 'aria-label': t('objects.type'), onchange: (e: Event) => { placeType = (e.target as HTMLSelectElement).value as ObjectType; } }) as HTMLSelectElement;
    for (const type of OBJECT_TYPES) typeSelect.append(h('option', { value: type }, t(`objects.type.${type}`)));
    typeSelect.value = placeType;
    const palette = h('div', { class: 'fo-palette', role: 'group', 'aria-label': t('objects.color') });
    for (const hex of OBJECT_PALETTE) {
        palette.append(h('button', {
            type: 'button', class: 'fo-swatch', 'data-hex': hex, title: hex, 'aria-label': hex,
            style: `background:${hex}`,
            onclick: () => chooseColor(hex)
        }));
    }
    const placeBtn = h('button', { type: 'button', class: 'btn fo-btn', 'data-action': 'obj-place', 'aria-pressed': 'false', onclick: () => setPlacing(!placing) }, t('objects.place')) as HTMLButtonElement;
    const centerBtn = h('button', { type: 'button', class: 'btn fo-btn', 'data-action': 'obj-center', onclick: () => void placeCenter() }, t('objects.center')) as HTMLButtonElement;
    const uniformBtn = h('button', {
        type: 'button', class: 'btn fo-btn gizmo-btn', 'data-action': 'obj-uniform', 'aria-pressed': 'false',
        title: `${t('objects.uniform')} (${t('objects.mode.scale')})`, onclick: () => setUniform(!uniformScale)
    }, t('objects.uniform')) as HTMLButtonElement;
    const modeButtons: HTMLButtonElement[] = [];
    const modeRow = h('div', { class: 'fo-row fo-modes', role: 'group', 'aria-label': t('objects.gizmo') },
        h('span', { class: 'fo-mode-label' }, t('objects.gizmo')),
        ...(['translate', 'rotate', 'scale'] as const).map((m) => {
            const key = m === 'translate' ? 'G' : m === 'rotate' ? 'R' : 'S';
            const b = h('button', {
                type: 'button', class: 'btn fo-btn gizmo-btn', 'data-gizmo': m,
                title: `${t(`objects.mode.${m}`)} (${key})`, onclick: () => setGizmoMode(m)
            }, t(`objects.mode.${m}`)) as HTMLButtonElement;
            modeButtons.push(b);
            return b;
        }),
        uniformBtn);
    const undoBtn = h('button', { type: 'button', class: 'btn fo-btn', 'data-action': 'obj-undo', onclick: () => undo() }, t('objects.undo')) as HTMLButtonElement;
    const redoBtn = h('button', { type: 'button', class: 'btn fo-btn', 'data-action': 'obj-redo', onclick: () => redo() }, t('objects.redo')) as HTMLButtonElement;
    const visibleBox = h('input', { type: 'checkbox', checked: true, 'data-action': 'obj-visible', onchange: (e: Event) => { manager.setVisible((e.target as HTMLInputElement).checked); } }) as HTMLInputElement;
    const csvInput = h('input', { type: 'file', accept: '.csv,text/csv', hidden: true, 'data-testid': 'obj-csv-input', onchange: (e: Event) => void importCsv(e.target as HTMLInputElement) }) as HTMLInputElement;
    const panel = h('aside', { class: 'frame-objects interactive', 'data-testid': 'framing-objects-panel', role: 'dialog', 'aria-label': t('objects.title'), hidden: true },
        h('div', { class: 'fo-head' },
            h('h2', {}, t('objects.title')),
            h('button', { type: 'button', class: 'fo-x', 'aria-label': t('common.close'), 'data-action': 'obj-close', onclick: () => setOpen(false) }, '×')),
        h('div', { class: 'fo-body' },
            h('div', { class: 'fo-row' },
                h('label', { class: 'fo-field' }, h('span', {}, t('objects.type')), typeSelect),
                palette),
            h('div', { class: 'fo-row' }, placeBtn, centerBtn),
            h('p', { class: 'fo-hint' }, t('objects.place.hint')),
            modeRow,
            list,
            editor,
            h('div', { class: 'fo-row fo-actions' }, undoBtn, redoBtn,
                h('label', { class: 'fo-check' }, visibleBox, t('objects.visible'))),
            h('div', { class: 'fo-row fo-actions' },
                h('button', { type: 'button', class: 'btn fo-btn', 'data-action': 'obj-import', onclick: () => csvInput.click() }, t('objects.import')),
                h('button', { type: 'button', class: 'btn fo-btn', 'data-action': 'obj-export', onclick: () => exportCsv() }, t('objects.export')),
                h('button', { type: 'button', class: 'btn fo-btn danger', 'data-action': 'obj-clear', onclick: () => clearAll() }, t('objects.clear'))),
            csvInput,
            status));
    ctx.ui.append(panel);

    // ---- persistence / history ----
    function saveStored(): void {
        if (loadingStored) return;
        try {
            localStorage.setItem(sceneStoreKey(ctx), JSON.stringify(manager.serialize()));
        } catch {
            /* storage unavailable */
        }
    }

    function loadStored(): void {
        loadingStored = true;
        try {
            const raw = localStorage.getItem(sceneStoreKey(ctx));
            const list = raw ? (JSON.parse(raw) as SceneObject[]) : [];
            manager.load(Array.isArray(list) ? list : []);
        } catch {
            try { manager.clear(); } catch { /* ignore */ }
        } finally {
            loadingStored = false;
        }
        past.length = 0;
        future.length = 0;
        editorForId = undefined;
        // custom objects are part of the scan: kept on screen in normal flight too, not only in framing mode
        manager.setVisible(true);
        visibleBox.checked = true;
        renderUI(true);
    }

    function pushHistory(): void {
        past.push(clone(manager.serialize()));
        if (past.length > HISTORY_MAX) past.shift();
        future.length = 0;
        syncHistoryButtons();
    }

    function applySnapshot(snap: SceneObject[]): void {
        const keep = manager.selectedIdValue;
        loadingStored = true;
        try {
            manager.load(clone(snap));
            manager.select(keep && snap.some((r) => r.id === keep) ? keep : null);
        } finally {
            loadingStored = false;
        }
        saveStored();
        editorForId = undefined;
        renderUI(true);
    }

    function undo(): void {
        if (!past.length) return;
        future.push(clone(manager.serialize()));
        const prev = past.pop()!;
        applySnapshot(prev);
    }

    function redo(): void {
        if (!future.length) return;
        past.push(clone(manager.serialize()));
        const next = future.pop()!;
        applySnapshot(next);
    }

    function syncHistoryButtons(): void {
        undoBtn.disabled = past.length === 0;
        redoBtn.disabled = future.length === 0;
    }

    // ---- mutations ----
    function setStatus(text: string, isError = false): void {
        status.textContent = text;
        status.classList.toggle('bad', isError);
    }

    function typeCount(type: ObjectType): number {
        return manager.list().filter((r) => r.type === type).length;
    }

    function addFromSurface(surface: { position: { x: number; y: number; z: number }; normal: { x: number; y: number; z: number } }): void {
        const size = manager.measure().span * 0.04;
        const half = size * 0.5;
        const n = surface.normal;
        const p = surface.position;
        const position: [number, number, number] = [p.x + n.x * half, p.y + n.y * half, p.z + n.z * half];
        const count = typeCount(placeType) + 1;
        pushHistory();
        manager.add({
            type: placeType,
            name: `${t(`objects.type.${placeType}`)} ${count}`,
            position,
            scale: [size, size, size],
            color: placeColor
        });
        setStatus('');
    }

    async function placeAtCanvas(nx: number, ny: number): Promise<void> {
        if (!active) return;
        const surface = await manager.placeAtSurface(nx, ny);
        if (!active) return;
        if (!surface) {
            setStatus(t('objects.miss'), true);
            return;
        }
        addFromSurface(surface);
    }

    async function placeCenter(): Promise<void> {
        if (!active) return;
        const surface = await manager.centerPlacement();
        if (!active) return;
        addFromSurface(surface);
    }

    function setPlacing(on: boolean): void {
        placing = !!on && active && open;
        placeBtn.classList.toggle('active', placing);
        placeBtn.setAttribute('aria-pressed', String(placing));
        document.body.classList.toggle('framing-placing', placing);
        placePending = null;
    }

    function chooseColor(hex: string): void {
        placeColor = hex;
        const sel = manager.selected;
        if (sel) {
            pushHistory();
            manager.update(sel.id, { color: hex });
        }
        syncPalette();
    }

    function clearAll(): void {
        if (!manager.list().length) return;
        pushHistory();
        manager.clear();
        setStatus('');
    }

    function exportCsv(): void {
        const all = manager.serialize();
        if (!all.length) {
            setStatus(t('objects.exportEmpty'), true);
            return;
        }
        const sceneName = ctx.scene.local?.name ?? ctx.scene.id;
        const csv = objectsToCsv(all, sceneName);
        const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${sceneName.replace(/\.[^.]+$/, '')}_objects.csv`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        setStatus(t('objects.exported', { n: all.length }));
    }

    async function importCsv(input: HTMLInputElement): Promise<void> {
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        try {
            const list = parseObjectsCsv(await file.text());
            pushHistory();
            manager.load(list);
            manager.select(null);
            editorForId = undefined;
            setPlacing(false);
            setStatus(t('objects.imported', { n: list.length }));
            renderUI(true);
        } catch (e) {
            setStatus(t('objects.importFailed', { msg: String((e as Error)?.message ?? e) }), true);
        }
    }

    // ---- rendering ----
    function syncPalette(): void {
        const cur = (manager.selected?.color ?? placeColor).toLowerCase();
        for (const el of palette.querySelectorAll<HTMLButtonElement>('.fo-swatch')) {
            el.classList.toggle('active', (el.dataset.hex ?? '').toLowerCase() === cur);
        }
    }

    function renderList(): void {
        clear(list);
        const recs = manager.list();
        if (!recs.length) {
            list.append(h('li', { class: 'fo-empty' }, t('objects.empty')));
            return;
        }
        const selId = manager.selectedIdValue;
        for (const rec of recs) {
            const li = h('li', { class: `fo-item${rec.id === selId ? ' active' : ''}`, 'data-id': rec.id, tabindex: '0', role: 'button' },
                h('span', { class: 'fo-dot', style: `background:${rec.color}` }),
                h('span', { class: 'fo-name' }, rec.name),
                h('span', { class: 'fo-kind' }, t(`objects.type.${rec.type}`)));
            li.addEventListener('click', () => selectObject(rec.id));
            li.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectObject(rec.id); }
            });
            list.append(li);
        }
    }

    function selectObject(id: string): void {
        if (id === manager.selectedIdValue) return;
        placeColor = manager.get(id)?.color ?? placeColor;
        manager.select(id);
    }

    // ---- gizmo mode (translate / rotate / scale, plus uniform scaling) ----
    function syncGizmoButtons(): void {
        const hasSel = !!manager.selected;
        for (const b of modeButtons) {
            b.classList.toggle('active', b.dataset.gizmo === gizmoMode);
            b.setAttribute('aria-pressed', String(b.dataset.gizmo === gizmoMode));
            b.disabled = !hasSel;
        }
        uniformBtn.classList.toggle('active', uniformScale);
        uniformBtn.setAttribute('aria-pressed', String(uniformScale));
        uniformBtn.disabled = !hasSel;
    }

    function setGizmoMode(mode: GizmoMode): void {
        if (mode === gizmoMode) return;
        gizmo.endDrag();
        gizmoMode = mode;
        syncGizmoButtons();
    }

    function setUniform(on: boolean): void {
        uniformScale = !!on;
        syncGizmoButtons();
    }

    function vecField(labelKey: string, field: 'position' | 'rotation' | 'scale', rec: SceneObject): HTMLElement {
        const inputs: HTMLInputElement[] = [];
        const apply = (commit: boolean, first: boolean): void => {
            const vals = inputs.map((i) => parseFloat(i.value));
            if (vals.some((v) => !Number.isFinite(v))) return;
            if (first) pushHistory();
            manager.update(rec.id, { [field]: [vals[0], vals[1], vals[2]] }, { persist: false });
            if (commit) manager.commit();
        };
        const row = h('div', { class: 'fo-vec' },
            h('span', { class: 'fo-vec-label' }, t(labelKey)),
            ...(['x', 'y', 'z'] as const).map((axis, i) => {
                const input = h('input', {
                    type: 'number', step: 'any', class: 'fo-num', 'data-field': `${field}.${axis}`, 'aria-label': `${t(labelKey)} ${axis.toUpperCase()}`, value: String(roundInput(rec[field][i]))
                }) as HTMLInputElement;
                let session = false;
                input.addEventListener('focus', () => { session = false; });
                input.addEventListener('input', () => { apply(false, !session); session = true; });
                input.addEventListener('change', () => { apply(true, false); session = false; });
                inputs.push(input);
                return input;
            }));
        return row;
    }

    function buildEditor(rec: SceneObject | null): void {
        clear(editor);
        editorForId = rec?.id ?? null;
        if (!rec) {
            editor.hidden = true;
            return;
        }
        editor.hidden = false;
        const nameInput = h('input', { type: 'text', class: 'fo-text', 'data-field': 'name', value: rec.name, 'aria-label': t('objects.name') }) as HTMLInputElement;
        let nameSession = false;
        nameInput.addEventListener('focus', () => { nameSession = false; });
        nameInput.addEventListener('input', () => {
            if (!nameSession) { pushHistory(); nameSession = true; }
            manager.update(rec.id, { name: nameInput.value }, { persist: false });
        });
        nameInput.addEventListener('change', () => { manager.commit(); nameSession = false; });

        const opacity = h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: String(rec.opacity), 'data-field': 'opacity', 'aria-label': t('objects.opacity') }) as HTMLInputElement;
        const opacityOut = h('output', { class: 'fo-out' }, rec.opacity.toFixed(2));
        let opacitySession = false;
        opacity.addEventListener('focus', () => { opacitySession = false; });
        opacity.addEventListener('input', () => {
            if (!opacitySession) { pushHistory(); opacitySession = true; }
            opacityOut.textContent = Number(opacity.value).toFixed(2);
            manager.update(rec.id, { opacity: Number(opacity.value) }, { persist: false });
        });
        opacity.addEventListener('change', () => { manager.commit(); opacitySession = false; });

        editor.append(
            h('div', { class: 'fo-field fo-field-wide' }, h('span', {}, t('objects.name')), nameInput),
            vecField('objects.position', 'position', rec),
            vecField('objects.rotation', 'rotation', rec),
            vecField('objects.scale', 'scale', rec),
            h('div', { class: 'fo-vec' }, h('span', { class: 'fo-vec-label' }, t('objects.opacity')), opacity, opacityOut),
            h('div', { class: 'fo-row fo-actions' },
                h('button', { type: 'button', class: 'btn fo-btn', 'data-action': 'obj-duplicate', onclick: () => { pushHistory(); manager.duplicate(manager.selectedIdValue); } }, t('objects.duplicate')),
                h('button', { type: 'button', class: 'btn fo-btn danger', 'data-action': 'obj-delete', onclick: () => { pushHistory(); manager.remove(manager.selectedIdValue); } }, t('objects.delete'))));
    }

    function syncEditorValues(): void {
        const rec = manager.selected;
        if (!rec) {
            if (editorForId !== null) buildEditor(null);
            return;
        }
        if (editorForId !== rec.id) {
            buildEditor(rec);
            return;
        }
        // keep focused inputs untouched; refresh the rest (drag updates position while not typing)
        const activeEl = document.activeElement;
        for (const input of editor.querySelectorAll<HTMLInputElement>('[data-field]')) {
            if (input === activeEl) continue;
            const f = input.dataset.field ?? '';
            if (f === 'name') input.value = rec.name;
            else if (f === 'opacity') input.value = String(rec.opacity);
            else {
                const [vec, axis] = f.split('.');
                const idx = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
                const arr = rec[vec as 'position' | 'rotation' | 'scale'];
                if (arr) input.value = String(roundInput(arr[idx]));
            }
        }
        const out = editor.querySelector<HTMLOutputElement>('.fo-out');
        if (out) out.textContent = rec.opacity.toFixed(2);
    }

    function renderUI(full = false): void {
        renderList();
        syncEditorValues();
        syncPalette();
        syncGizmoButtons();
        syncHistoryButtons();
        if (full && !manager.selected && editorForId !== null) buildEditor(null);
        placeBtn.disabled = !open;
        centerBtn.disabled = !open;
    }

    function roundInput(v: number): number {
        if (!Number.isFinite(v)) return 0;
        return Math.round(v * 10000) / 10000;
    }

    // hooks from the object manager: persist + refresh
    manager.onChange = (persist = true) => {
        if (loadingStored) return;
        if (persist !== false) saveStored();
        if (open) renderUI();
    };

    // ---- panel / framing lifecycle ----
    function setOpen(on: boolean): void {
        open = !!on && active;
        panel.hidden = !open;
        button.classList.toggle('active', open);
        button.setAttribute('aria-expanded', String(open));
        if (!open) setPlacing(false);
        if (open) {
            manager.setVisible(true);
            visibleBox.checked = true;
            renderUI(true);
        }
    }

    function toggle(): void {
        if (!active) return;
        setOpen(!open);
    }

    function enter(): void {
        active = true;
        manager.setVisible(true);
        visibleBox.checked = true;
        setOpen(false);
        button.disabled = false;
        renderUI(true);
    }

    function leave(): void {
        active = false;
        open = false;
        panel.hidden = true;
        button.classList.remove('active');
        button.setAttribute('aria-expanded', 'false');
        placing = false;
        placeBtn.classList.remove('active');
        placeBtn.setAttribute('aria-pressed', 'false');
        document.body.classList.remove('framing-placing', 'fg-hover', 'fg-drag');
        gizmo.endDrag();
        gizmoDragPushed = false;
        gizmo.clearHover();
        drag = null;
        placePending = null;
        // objects stay visible in normal flight: leaving framing does not hide them
    }

    // ---- pointer / keyboard ----
    function canvasPoint(clientX: number, clientY: number): { nx: number; ny: number } {
        const r = ctx.canvas.getBoundingClientRect();
        return { nx: (clientX - r.left) / Math.max(1, r.width), ny: (clientY - r.top) / Math.max(1, r.height) };
    }

    function pointerDown(e: PointerEvent): boolean {
        if (!active || e.button !== 0) return false;
        if (placing) {
            placePending = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
            return true;
        }
        // gizmo first: grabbing an arrow / square / ring drags the selected object along that axis
        const axis = gizmo.hitTest(e.clientX, e.clientY);
        if (axis !== null && gizmo.beginDrag(axis, e.pointerId, e.clientX, e.clientY)) {
            gizmoDragPushed = false;
            return true;
        }
        if (!open) return false;
        const p = canvasPoint(e.clientX, e.clientY);
        const hit = manager.pickAt(p.nx, p.ny);
        if (!hit) {
            if (manager.selectedIdValue) manager.select(null);
            return false;
        }
        if (manager.selectedIdValue !== hit) selectObject(hit);
        const rec = manager.get(hit);
        if (!rec) return true;
        const normal = manager.cameraForwardRaw();
        const hit0 = manager.intersectPlane(p.nx, p.ny, rec.position, normal);
        drag = hit0
            ? {
                id: hit, pointerId: e.pointerId, plane: [rec.position[0], rec.position[1], rec.position[2]], normal,
                startHit: { x: hit0.x, y: hit0.y, z: hit0.z }, startPos: [rec.position[0], rec.position[1], rec.position[2]], pushed: false
            }
            : null;
        return true;
    }

    function pointerMove(e: PointerEvent): boolean {
        if (!active) return false;
        if (gizmo.isDragging && e.pointerId === gizmo.draggingPointer) {
            gizmo.moveDrag(e.clientX, e.clientY);
            return true;
        }
        if (placePending && e.pointerId === placePending.pointerId) {
            if (Math.hypot(e.clientX - placePending.x, e.clientY - placePending.y) > 6) placePending.moved = true;
            return true;
        }
        if (!drag || e.pointerId !== drag.pointerId) {
            gizmo.hover(e.clientX, e.clientY);
            return false;
        }
        const p = canvasPoint(e.clientX, e.clientY);
        const hit = manager.intersectPlane(p.nx, p.ny, drag.plane, drag.normal);
        if (!hit) return true;
        const dx = hit.x - drag.startHit.x;
        const dy = hit.y - drag.startHit.y;
        const dz = hit.z - drag.startHit.z;
        if (Math.hypot(dx, dy, dz) < 1e-6) return true;
        if (!drag.pushed) { pushHistory(); drag.pushed = true; }
        manager.update(drag.id, { position: [drag.startPos[0] + dx, drag.startPos[1] + dy, drag.startPos[2] + dz] }, { persist: false });
        return true;
    }

    function pointerUp(e: PointerEvent): boolean {
        if (!active) return false;
        if (gizmo.isDragging && e.pointerId === gizmo.draggingPointer) {
            gizmo.endDrag();
            return true;
        }
        if (placePending && e.pointerId === placePending.pointerId) {
            const info = placePending;
            placePending = null;
            if (!info.moved) {
                const p = canvasPoint(e.clientX, e.clientY);
                void placeAtCanvas(p.nx, p.ny);
            }
            return true;
        }
        if (drag && e.pointerId === drag.pointerId) {
            const d = drag;
            drag = null;
            if (d.pushed) manager.commit();
            return true;
        }
        return false;
    }

    function pointerCancel(e: PointerEvent): void {
        if (gizmo.isDragging && e.pointerId === gizmo.draggingPointer) gizmo.endDrag();
        if (placePending?.pointerId === e.pointerId) placePending = null;
        if (drag?.pointerId === e.pointerId) {
            const d = drag;
            drag = null;
            if (d.pushed) manager.commit();
        }
    }

    function handleKey(e: KeyboardEvent): boolean {
        if (!active) return false;
        if (e.key === 'Escape') {
            if (placing) { setPlacing(false); return true; }
            if (isTyping() && panel.contains(document.activeElement)) {
                (document.activeElement as HTMLElement).blur();
                return true;
            }
            return false;
        }
        if (!open || isTyping()) return false;
        const mod = e.ctrlKey || e.metaKey;
        const key = e.key.toLowerCase();
        if (mod && key === 'z') {
            e.preventDefault();
            if (e.shiftKey) redo(); else undo();
            return true;
        }
        if (mod && key === 'y') { e.preventDefault(); redo(); return true; }
        if (mod && key === 'd') { e.preventDefault(); if (manager.selectedIdValue) { pushHistory(); manager.duplicate(manager.selectedIdValue); } return true; }
        if ((e.key === 'Delete' || e.key === 'Backspace') && manager.selectedIdValue) {
            e.preventDefault();
            pushHistory();
            manager.remove(manager.selectedIdValue);
            return true;
        }
        if (!mod && !e.altKey && (key === 'g' || key === 'r' || key === 's')) {
            e.preventDefault();
            setGizmoMode(key === 'g' ? 'translate' : key === 'r' ? 'rotate' : 'scale');
            return true;
        }
        return false;
    }

    ctx.events.on('session', () => {
        // a scene switch ends framing mode: load the new scene's stored objects (shown in flight as well)
        active = false;
        open = false;
        panel.hidden = true;
        document.body.classList.remove('framing-placing', 'fg-hover', 'fg-drag');
        gizmo.endDrag();
        gizmoDragPushed = false;
        gizmo.clearHover();
        drag = null;
        placePending = null;
        loadStored();
    });

    // initial stored objects for this scene: visible from the start (normal flight and framing alike)
    loadStored();
    button.disabled = true;
    syncPalette();

    const controller: FramingObjectsController = {
        button, panel,
        get active() { return active; },
        get open() { return open; },
        enter, leave, toggle, handleKey, pointerDown, pointerMove, pointerUp, pointerCancel,
        hook: () => ({
            active, open, placing,
            storedKey: sceneStoreKey(ctx),
            list: () => manager.serialize(),
            selectedId: () => manager.selectedIdValue,
            world: (id?: string) => manager.worldOf(id ?? manager.selectedIdValue),
            measure: () => manager.measure(),
            mode: () => gizmoMode,
            setMode: (m: GizmoMode) => setGizmoMode(m),
            uniform: () => uniformScale,
            setUniform: (on: boolean) => setUniform(on),
            visible: () => manager.isVisible,
            gizmoShown: () => active && manager.isVisible && ctx.renderer.fisheye <= 0 && !!manager.selected,
            project: (x: number, y: number, z: number) => manager.projectRaw(x, y, z),
            hit: (clientX: number, clientY: number) => gizmo.hitTest(clientX, clientY),
            dragging: () => gizmo.isDragging,
            placeCenter: async () => { await placeCenter(); return manager.serialize(); },
            placeAt: async (nx: number, ny: number) => { await placeAtCanvas(nx, ny); return manager.serialize(); },
            pickAt: (nx: number, ny: number) => manager.pickAt(nx, ny),
            ray: (nx: number, ny: number) => { const r = manager.rayRaw(nx, ny); return r ? { origin: [r.origin.x, r.origin.y, r.origin.z], dir: [r.dir.x, r.dir.y, r.dir.z] } : null; },
            select: (id: string | null) => manager.select(id),
            undo, redo,
            csv: () => objectsToCsv(manager.serialize(), ctx.scene.local?.name ?? ctx.scene.id),
            importCsv: (text: string) => {
                const l = parseObjectsCsv(text);
                pushHistory();
                manager.load(l);
                manager.select(null);
                setStatus(t('objects.imported', { n: l.length }));
                renderUI(true);
                return l;
            }
        })
    };
    ctx.hook.objects = () => controller.hook();
    return controller;
}
