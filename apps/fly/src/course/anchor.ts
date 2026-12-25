// Lane w1-anchor (train 5, design C:/dev/.gsfpv-lanes/designs/w1-diag.md R1): where a generated course grows from. Since car
// 3 the generator walked from the analysis core, the voxels' roughest window, and on scans whose roughest place is a badly
// captured fringe every course landed there (eb5f51dc: gate 1 540 m from the author's camera). A course now grows from the
// pilot's place: the drone when it is in the air or paused in the air, the spawn (the author's camera, session findSpawn)
// when it is parked there or the scene has just loaded. DOM-free: tools/bench/test/w1-anchor.test.ts runs it in Node.
// Lane m90-gen (the owner's message 90, 2026-12-20: "the moment I pressed Ctrl-Shift-G should be taken as the place"): the
// place is read at the PRESS (Shift+G, the pause menu's Generate, the editor's, Fly by Sound's direct press), not when the
// job is sent after the dialog, the walls and the scene-size wait. CoursePress is the one record of the presses: their
// place, the pause from a dialog's build until the course is laid, and Esc's cancel (tools/bench/test/m90-press.test.ts).
import { S } from '@gsfpv/sim-core';
import { relativeTransform } from '@gsfpv/collision';
import { courseAnchor } from '@gsfpv/tracks/request';
import type { CourseAnchor } from '@gsfpv/tracks/request';
import { isParked } from './progress';

/** The scene transform of the flown world (session.transform: flown = s * file + t). */
export interface FlownFrame {
    readonly s: number;
    readonly t: readonly number[];
}

/** The anchor of a course asked now: the spawn while the drone is parked on it, else the drone's place (whole flown m). */
export function pilotAnchor(sim: ArrayLike<number>, spawn: ArrayLike<number>): CourseAnchor {
    return courseAnchor(pilotPlace(sim, spawn));
}

/** The same rule unrounded: the spawn while parked on it, else the drone. */
function pilotPlace(sim: ArrayLike<number>, spawn: ArrayLike<number>): readonly [number, number, number] {
    return isParked(sim, spawn) ? [spawn[0]!, spawn[1]!, spawn[2]!] : [sim[S.px]!, sim[S.py]!, sim[S.pz]!];
}

/** The pilot's place at a press: flown metres in the frame of that moment, and the press's number (CoursePress). */
export interface PressedPlace {
    readonly at: readonly [number, number, number];
    readonly frame: FlownFrame;
    readonly id: number;
}

/** Where generate() takes the anchor from: the pilot's place read when the job is sent ('pilot': the place of now, for a
 *  caller without a press), the place of a press ('pressed', lane m90-gen: a key, the dialog, a press of the sound mode), or
 *  the one a link or a room's course named ('named'; null: an old 'g2.' link without one, laid from the analysis core as
 *  before, so the course it names stays the same). */
export type AnchorFrom =
    | { readonly kind: 'pilot' }
    | { readonly kind: 'pressed'; readonly place: PressedPlace }
    | { readonly kind: 'named'; readonly anchor: CourseAnchor | null };
export const FROM_PILOT: AnchorFrom = { kind: 'pilot' };

/**
 * The anchor a job gets. A pressed place is carried into the frame of now: a Scene size set between the press and the job
 * (the 'no course fits' press) rescales the flown world round the drone, and the pressed scene point moves with it.
 */
export function anchorOf(from: AnchorFrom, sim: ArrayLike<number>, spawn: ArrayLike<number>, now: FlownFrame): CourseAnchor | null {
    if (from.kind === 'named') return from.anchor;
    if (from.kind === 'pilot') return pilotAnchor(sim, spawn);
    const { at, frame } = from.place;
    const rel = relativeTransform({ s: frame.s, t: [frame.t[0]!, frame.t[1]!, frame.t[2]!] }, { s: now.s, t: [now.t[0]!, now.t[1]!, now.t[2]!] });
    return courseAnchor([rel.s * at[0] + rel.t[0], rel.s * at[1] + rel.t[1], rel.s * at[2] + rel.t[2]]);
}

/** The flight's hold for the making of a course (FlightContext.pause / resume with the reason 'course'). */
export interface MakingHold {
    pause(): void;
    resume(): void;
}

/**
 * The presses that ask for a course. press() reads the place; hold() keeps the flight paused from a dialog's build until
 * laid() (the course is shown) or failed() (an answer without a course); cancel() (Esc, the progress box's Cancel) drops
 * every press made so far, so a job still waiting for the walls or the scene size builds nothing, and resumes the flight.
 */
export class CoursePress {
    private last = 0;
    private cancelledTo = 0;
    private holding = false;

    constructor(private readonly flight: MakingHold) {}

    /** a press now: the pilot's place (the spawn while parked on it) in the frame of now */
    press(sim: ArrayLike<number>, spawn: ArrayLike<number>, frame: FlownFrame): AnchorFrom {
        return { kind: 'pressed', place: { at: pilotPlace(sim, spawn), frame: { s: frame.s, t: [frame.t[0]!, frame.t[1]!, frame.t[2]!] }, id: ++this.last } };
    }

    /** the flight stays paused until the course is laid, fails or is cancelled */
    hold(): void {
        if (this.holding) return;
        this.holding = true;
        this.flight.pause();
    }

    get held(): boolean {
        return this.holding;
    }

    /** the course is shown, or its making ended without one: the flight goes on */
    laid(): void {
        if (!this.holding) return;
        this.holding = false;
        this.flight.resume();
    }

    /** Esc or Cancel: the presses so far build nothing; the flight goes on */
    cancel(): void {
        this.cancelledTo = this.last;
        this.laid();
    }

    /** false for a press cancelled while its job waited (the walls, the scene size) */
    live(from: AnchorFrom): boolean {
        return from.kind !== 'pressed' || from.place.id > this.cancelledTo;
    }
}
