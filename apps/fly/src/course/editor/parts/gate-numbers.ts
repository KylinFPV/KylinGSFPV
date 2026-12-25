// Lane edit4b, gate numbers (design edit4 section 3, the owner's complaint E8: "you write there is a problem with gate N and I
// have no idea which gate that is, they carry no numbers"). In mode 'edit' every gate in view carries its number (from 1, as
// every message counts) in a label over its top: lime like the flight's number plate, the selected gate's yellow like its
// paint, a gate the check refuses red. A label that would lie over a nearer one, over the editor's bars or behind the eye is
// dropped (numberSpots, pure). The pointing (Services.pointAt, ./point.ts) flashes a label and draws the edge arrow.
// Lane n-path S3: a gate whose big label is dropped gets a small number riding the light path just before it
// (pathNumberSpots, pure), so from the overview every gate in view has its number.
import { quatRotate } from '@shramko/sonic-fpv';
import type { RouteGate } from '@gsfpv/tracks';
import { approachPoint } from '../../light-path-geom';
import { badGates } from '../rules';
import { gateFlownPose, type FlownPose, type V3 } from '../drag';
import type { EditorSeam } from '../seam';
import { GatePointer, type ArrowSpot } from './point';
import './life.css';

/** A label's box is at least this many CSS px wide and high (design: 16 px bold digits, at least a 24 px box) */
export const LABEL_BOX_PX = 28;
/** the label's bottom stands this far over the projected gate top */
export const LABEL_LIFT_PX = 4;
/** the label's point is over the gate's centre by this share of its opening, plus LABEL_TOP_M (a gate with no opening) */
export const LABEL_TOP_SHARE = 0.6;
export const LABEL_TOP_M = 0.3;

/** A gate's top on the page: its number (from 1), CSS px, and the depth along the view (m); null: behind the eye */
export interface NumberPoint {
    readonly n: number;
    readonly x: number;
    readonly y: number;
    readonly depth: number;
}
/** a label kept: the gate's number and the label's centre */
export interface NumberSpot {
    readonly n: number;
    readonly x: number;
    readonly y: number;
}
/** a page rectangle no label may lie over (left, top, right, bottom, CSS px) */
export type Box = readonly [number, number, number, number];

const overlaps = (ax: number, ay: number, bx: number, by: number, box: number): boolean => Math.abs(ax - bx) < box && Math.abs(ay - by) < box;

/**
 * The labels to draw: one per gate whose top is in front of the eye and whose label lies inside the w x h view and over none
 * of `blocked`; where two labels would overlap the nearer gate keeps its label (the numbers in `first`, the selected and the
 * pointed gate, keep theirs before any). Sorted by number.
 */
export function numberSpots(points: readonly (NumberPoint | null)[], w: number, h: number, blocked: readonly Box[] = [], first: readonly number[] = [], box = LABEL_BOX_PX): NumberSpot[] {
    const half = box / 2;
    const cands = points
        .filter((p): p is NumberPoint => p !== null && p.depth > 0 && Number.isFinite(p.x) && Number.isFinite(p.y))
        .map((p) => ({ n: p.n, x: p.x, y: p.y - LABEL_LIFT_PX - half, depth: p.depth, rank: first.includes(p.n) ? first.indexOf(p.n) : first.length }))
        .filter((p) => p.x - half >= 0 && p.x + half <= w && p.y - half >= 0 && p.y + half <= h)
        .filter((p) => !blocked.some((b) => p.x + half > b[0] && p.x - half < b[2] && p.y + half > b[1] && p.y - half < b[3]))
        .sort((a, b) => a.rank - b.rank || a.depth - b.depth || a.n - b.n);
    const kept: NumberSpot[] = [];
    for (const c of cands) if (!kept.some((k) => overlaps(k.x, k.y, c.x, c.y, box))) kept.push({ n: c.n, x: c.x, y: c.y });
    return kept.sort((a, b) => a.n - b.n);
}

/** Lane n-path S3 (brief Decision 6: from the overview only 11 of 31 gates carried a number): a small number's box (CSS px) */
export const SMALL_BOX_PX = 20;
/** metres before its gate where a small number may ride the light path, the first that is free wins */
export const PATH_NUMBER_BEFORE_M: readonly number[] = [2, 1, 3, 4];
/** how many rings of one small box a small number may move off its path point when every path point is taken */
export const SMALL_NUDGE_RINGS = 3;

/** the shifts (in boxes) of ring r round a point: r 0 is the point itself; nearer and level shifts first */
function ring(r: number): [number, number][] {
    if (r === 0) return [[0, 0]];
    const out: [number, number][] = [];
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (Math.max(Math.abs(dx), Math.abs(dy)) === r) out.push([dx, dy]);
    return out.sort((a, b) => Math.abs(a[1]) - Math.abs(b[1]) || Math.abs(a[0]) - Math.abs(b[0]) || a[0] - b[0] || a[1] - b[1]);
}

/**
 * Lane n-path S3: a small number for every gate that `big` (numberSpots) left without a label: on the light path just before
 * that gate (`cands[i]`: gate i + 1's path points on the page, PATH_NUMBER_BEFORE_M order), at the first point that lies inside
 * the w x h view, over none of `blocked`, no big label and no small number already placed; when every point is taken, the
 * nearest free place up to SMALL_NUDGE_RINGS small boxes off them. A gate whose path points are all behind the eye or off the
 * view gets none (the edge arrow points to it). Sorted by number; the centres.
 */
export function pathNumberSpots(cands: readonly (readonly (NumberPoint | null)[])[], big: readonly NumberSpot[], w: number, h: number, blocked: readonly Box[] = [], box = SMALL_BOX_PX, bigBox = LABEL_BOX_PX): NumberSpot[] {
    const half = box / 2;
    const taken = new Set(big.map((s) => s.n));
    const small: NumberSpot[] = [];
    const free = (x: number, y: number): boolean =>
        x - half >= 0 && x + half <= w && y - half >= 0 && y + half <= h &&
        !blocked.some((b) => x + half > b[0] && x - half < b[2] && y + half > b[1] && y - half < b[3]) &&
        !big.some((k) => overlaps(k.x, k.y, x, y, (box + bigBox) / 2)) &&
        !small.some((k) => overlaps(k.x, k.y, x, y, box));
    cands.forEach((list, i) => {
        if (taken.has(i + 1)) return;
        const pts = list.filter((p): p is NumberPoint => p !== null && p.depth > 0 && Number.isFinite(p.x) && Number.isFinite(p.y));
        for (let r = 0; r <= SMALL_NUDGE_RINGS; r++) {
            for (const p of pts) {
                const hit = ring(r).find(([dx, dy]) => free(p.x + dx * box, p.y + dy * box));
                if (hit) {
                    small.push({ n: i + 1, x: p.x + hit[0] * box, y: p.y + hit[1] * box });
                    return;
                }
            }
        }
    });
    return small.sort((a, b) => a.n - b.n);
}

/** the light path's points before a gate (flown frame), PATH_NUMBER_BEFORE_M order; `ground` the ground's height under a point
 *  at the gate centre's height (null: none known) */
export function pathNumberPoints(pose: FlownPose, ground: (p: V3) => number | null): V3[] {
    const f = quatRotate(pose.quat, [0, 0, 1]);
    const gate: RouteGate = { pos: [pose.pos[0], pose.pos[1], pose.pos[2]], normal: [-f[0], -f[1], -f[2]], openingM: pose.opening };
    return PATH_NUMBER_BEFORE_M.map((d) => {
        const p = approachPoint(gate, d, null);
        return approachPoint(gate, d, ground([p[0], pose.pos[1] + f[1] * d, p[2]]));
    });
}

/** the point a gate's label stands on: over the gate's centre by part of its opening (flown frame) */
export function labelPoint(pos: V3, opening: number): V3 {
    return [pos[0], pos[1] + LABEL_TOP_SHARE * opening + LABEL_TOP_M, pos[2]];
}

/** the editor's bars a label may not lie over (top bar, its menus, the selected gate's bar, the window, a question) */
const CHROME = '.ce-topbar, .ce-menu, .ce-gatebar, .ce-panel, .life-ask-back, .cl-edge';

function chromeBoxes(): Box[] {
    const out: Box[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(CHROME))) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) out.push([r.left, r.top, r.right, r.bottom]);
    }
    return out;
}

/** The DOM layer: one label per kept spot, reused by number, and the pointing's edge arrow. */
class NumberLayer {
    readonly root: HTMLDivElement;
    private readonly labels = new Map<number, HTMLDivElement>();
    private readonly arrow: HTMLButtonElement;

    constructor(onArrow: () => void) {
        this.root = document.createElement('div');
        this.root.className = 'cl-nums';
        this.arrow = document.createElement('button');
        this.arrow.type = 'button';
        this.arrow.className = 'cl-edge interactive';
        this.arrow.hidden = true;
        this.arrow.addEventListener('click', (e) => {
            e.stopPropagation();
            onArrow();
        });
        this.root.appendChild(this.arrow);
        document.body.appendChild(this.root);
    }

    /** `small`: the numbers riding the light path (pathNumberSpots), drawn SMALL_BOX_PX square */
    draw(spots: readonly NumberSpot[], small: readonly NumberSpot[], selected: number, bad: ReadonlySet<number>, flash: number, arrow: ArrowSpot | null, arrowTitle: string): void {
        const seen = new Set<number>();
        const smallSet = new Set(small.map((s) => s.n));
        for (const s of [...spots, ...small]) {
            seen.add(s.n);
            let el = this.labels.get(s.n);
            if (!el) {
                el = document.createElement('div');
                el.className = 'cl-num';
                el.textContent = String(s.n);
                el.dataset.gate = String(s.n);
                this.root.appendChild(el);
                this.labels.set(s.n, el);
            }
            const isSmall = smallSet.has(s.n);
            if (el.classList.contains('path') !== isSmall) {
                el.classList.toggle('path', isSmall);
                el.style.minWidth = isSmall ? `${SMALL_BOX_PX}px` : '';
                el.style.height = isSmall ? `${SMALL_BOX_PX}px` : '';
                el.style.lineHeight = isSmall ? `${SMALL_BOX_PX - 4}px` : '';
                el.style.fontSize = isSmall ? '12px' : '';
                el.style.padding = isSmall ? '0 2px' : '';
                el.style.borderRadius = isSmall ? `${SMALL_BOX_PX / 2}px` : '';
            }
            el.style.transform = `translate(${Math.round(s.x)}px, ${Math.round(s.y)}px) translate(-50%, -50%)`;
            el.classList.toggle('sel', s.n === selected + 1);
            el.classList.toggle('bad', s.n !== selected + 1 && bad.has(s.n - 1));
            el.classList.toggle('flash', s.n === flash + 1);
        }
        for (const [n, el] of this.labels) {
            if (seen.has(n)) continue;
            el.remove();
            this.labels.delete(n);
        }
        this.arrow.hidden = arrow === null;
        if (arrow) {
            this.arrow.textContent = `${arrow.glyph} ${arrow.n}`;
            this.arrow.title = arrowTitle;
            this.arrow.setAttribute('aria-label', arrowTitle);
            this.arrow.style.transform = `translate(${Math.round(arrow.x)}px, ${Math.round(arrow.y)}px) translate(-50%, -50%)`;
            this.arrow.classList.toggle('flash', flash >= 0);
        }
    }

    hide(): void {
        this.root.hidden = true;
    }

    show(): void {
        this.root.hidden = false;
    }

    remove(): void {
        this.root.remove();
        this.labels.clear();
    }
}

export function install(seam: EditorSeam): () => void {
    const pointer = new GatePointer(seam);
    const layer = new NumberLayer(() => pointer.arrowPressed());
    let mode: 'edit' | 'fly' = 'edit';
    // the light path's points before each gate (flown frame), worked out again only when the course or the frame changes
    let pathPts: { course: unknown; tr: string; pts: V3[][] } | null = null;
    const groundAt = (p: V3): number | null => {
        const d = seam.ray(p, [0, -1, 0], 80);
        return d === null ? null : p[1] - d;
    };
    const draw = (w: number, h: number): void => {
        const st = seam.state();
        if (!st || mode !== 'edit') return layer.hide();
        layer.show();
        const tr = seam.flown();
        const ids = st.course.gates.map((g) => g.id);
        const points = st.course.gates.map((g, i): NumberPoint | null => {
            const pose = gateFlownPose(g, tr);
            const p = seam.project(labelPoint(pose.pos, pose.opening));
            return p ? { n: i + 1, x: p[0], y: p[1], depth: p[2] } : null;
        });
        const now = performance.now();
        const flash = pointer.flashing(now);
        const first = [flash, st.selected].filter((i) => i >= 0).map((i) => i + 1);
        const blocked = chromeBoxes();
        const spots = numberSpots(points, w, h, blocked, first);
        const trKey = String(tr);
        if (!pathPts || pathPts.course !== st.course || pathPts.tr !== trKey) {
            pathPts = { course: st.course, tr: trKey, pts: st.course.gates.map((g) => pathNumberPoints(gateFlownPose(g, tr), groundAt)) };
        }
        const cands = pathPts.pts.map((list) => list.map((p, k): NumberPoint | null => {
            const q = seam.project(p);
            return q ? { n: k, x: q[0], y: q[1], depth: q[2] } : null;
        }));
        const small = pathNumberSpots(cands, spots, w, h, blocked);
        const arrow = pointer.arrow(points, [...spots, ...small], w, h, now);
        layer.draw(spots, small, st.selected, badGates(st.problems, ids), flash, arrow, pointer.arrowTitle());
        seam.hook('b', { numbers: { mode, labels: spots.map((s) => s.n), spots: spots.map((s) => [s.n, Math.round(s.x), Math.round(s.y)]), small: small.map((s) => [s.n, Math.round(s.x), Math.round(s.y)]), found: spots.length + small.length, gates: ids.length, arrow: arrow ? { n: arrow.n, x: Math.round(arrow.x), y: Math.round(arrow.y) } : null } });
    };
    const offs = [
        seam.on('frame', (e) => draw(e.w, e.h)),
        seam.on('mode', (e) => {
            mode = e.mode;
            if (mode === 'fly') {
                layer.hide();
                seam.hook('b', { numbers: { mode, labels: [], spots: [], gates: seam.state()?.course.gates.length ?? 0, arrow: null } });
            }
        }),
        seam.on('opened', () => { mode = 'edit'; }),
        pointer.install()
    ];
    return () => {
        for (const o of offs) o();
        layer.remove();
    };
}
