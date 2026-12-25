// Fly by Sound's lesson pilot (v0.12, docs/wip/v12-plan.md 2.3 and 4.2 step 4; spec section 5: "lessons start in
// self-levelling with low speed caps and with a pilot-friendly thrust assist ... No arming step for the pilot ...
// Works with keyboard, gamepad and RC radio").
//
// Installed by app/input.ts in Controls.assist while a lesson runs, for every source alike: the source's channels
// are read as the pilot's INTENTS (pitch stick forward, roll stick right, yaw stick turn, throttle stick up; centred
// asks for nothing, a radio's throttle in the middle holds the height), and the channels that fly are computed here
// before the arm gate reads them:
//   - arm: AutoArm (play/assist.ts) starts the motors with the first flying intent (a stick out of its deadband,
//     or the throttle above START_LIFT), with the throttle held low until the model is armed, so the radio's own
//     arm switch is not needed; the gate still sees an off -> on edge with the sticks centred and the throttle low.
//     When the model drops out by itself (a hidden tab, a stale radio) it is asked again with no new input;
//     when the pilot lands (descending on the ground) the motors stop until the next flying intent.
//   - 'velocity' control with altitude 'hold': GameAssist (play/game.ts) with the lesson's numeric caps (GameCaps:
//     maxSpeedMps, maxClimbMps, maxYawDps): sticks ask a speed, centred brakes and holds, the throttle stick asks a
//     climb or sink speed and centred holds the height. The ground below comes from a ray of the flight's own walls
//     (the voxel sweep of play/ground.ts costs 1.4 to 1.8 ms on lesson walls, a ray 0.006 ms: sonic-world.test.ts).
//   - other controls ('angle', 'horizon', 'acro'): the pilot's own sticks in that mode, the altitude help on the
//     throttle with 'hold', the pilot's throttle with 'own'.
//   - bumps (v0.13, M41-19): in a lesson world the flight model bounces the craft off what it touches (sim-core BumpRule
//     'slide'); every contact goes to the velocity loop (GameAssist.bump), which lets go of that surface, so the craft never
//     sticks to a pillar or a wall: tools/bench/test/sonic-bump.test.ts.
// The keyboard and the touch sticks reach it as intents too (GamePilot and EasyPilot pass their keys on instead of
// flying them while a lesson runs). Everything here is INPUT: the flight log replays without it (A6 untouched).
import { S } from '@gsfpv/sim-core';
import type { FlightMode, Sim } from '@gsfpv/sim-core';
import { applyDeadband } from '@gsfpv/input';
import type { LessonAssists } from '@shramko/sonic-fpv';
import { AltitudeHelp, AutoArm } from './assist';
import { GAME_SPEEDS, GameAssist, KEY_TURN_DPS } from './game';
import type { GameCaps, GameKeys } from './game';
import { GroundCache } from './ground';

/** A stick within this of its centre asks for nothing (a radio's sticks rest a little off centre). */
export const STICK_DEADBAND = 0.08;
/** The throttle stick above this (-1 bottom .. 1 top; 0 = the middle, hold) starts the motors, as Space does. */
export const START_LIFT = 0.25;
/** The ground below is looked at this often, ms of the input's time (play/ground.ts GroundCache: never once per report). */
export const LESSON_PROBE_EVERY_MS = 33;
/** How far below the craft the ground is looked for, m. */
export const LESSON_PROBE_M = 20;

/** What the lesson pilot reads around it. */
export interface LessonEnv {
    /** the flight model now (null while a scene switch has none) */
    sim(): Sim | null;
    paused(): boolean;
    /** the clearance of the craft's lowest point above the walls straight below, m; null: nothing within LESSON_PROBE_M */
    ground(sim: Sim): number | null;
    /**
     * the clearance of the craft's highest point under the walls straight above, m; null: nothing within LESSON_PROBE_M
     * (v0.13, W17: asked at take-off, so the hop stays inside a low way; without it the hop is the game scheme's 1 m)
     */
    above?(sim: Sim): number | null;
}

/** The walls' ray query (VoxelCollision.queryRay). */
export interface RayWalls {
    queryRay(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDist: number): { x: number; y: number; z: number } | null;
}

/** The clearance of the craft's lowest body point above the walls straight below it, by one ray; null when none. */
export function rayClearance(walls: RayWalls | null, sim: Sim): number | null {
    if (!walls) return null;
    const s = sim.s;
    const h = walls.queryRay(s[S.px], s[S.py], s[S.pz], 0, -1, 0, LESSON_PROBE_M);
    if (!h) return null;
    return Math.max(0, s[S.py] - h.y - sim.p.bodyBottom);
}

/**
 * The clearance of the craft's highest body point (level) under the walls straight above its footprint, m: the least of
 * five rays up, from its centre and from four points at its bound radius (a craft put at a block's edge has its centre's
 * ray miss the block that its rear ducts are under); null when none meets anything within LESSON_PROBE_M.
 */
export function rayClearanceUp(walls: RayWalls | null, sim: Sim): number | null {
    if (!walls) return null;
    const s = sim.s;
    const p = sim.p;
    const R = p.boundRadius;
    let best = Infinity;
    for (const [dx, dz] of [[0, 0], [R, 0], [-R, 0], [0, R], [0, -R]] as const) {
        const h = walls.queryRay(s[S.px] + dx, s[S.py], s[S.pz] + dz, 0, 1, 0, LESSON_PROBE_M);
        if (h && h.y < best) best = h.y;
    }
    if (best === Infinity) return null;
    const sp = p.spheres;
    let top = 0;
    for (let i = 0; i < sp.length; i += 4) top = Math.max(top, sp[i + 1] + sp[i + 3]);
    return Math.max(0, best - s[S.py] - top);
}

/** The flight mode a lesson's control flies in: velocity control commands tilts, which only angle mode turns into a tilt. */
export function lessonMode(a: LessonAssists): FlightMode {
    return a.control === 'velocity' ? 'angle' : a.control;
}

/** A lesson's caps as the game assist takes them; a cap the lesson leaves open is the game scheme's normal speed. */
export function lessonCaps(a: LessonAssists): GameCaps {
    return {
        horizontal: a.maxSpeedMps ?? GAME_SPEEDS.normal.horizontal,
        vertical: a.maxClimbMps ?? GAME_SPEEDS.normal.vertical,
        yawDps: a.maxYawDps ?? KEY_TURN_DPS
    };
}

/**
 * The lesson holds the craft still on purpose (the ears-* lessons: listening only): no auto-arm and every cap 0, so nothing
 * flies it. Such a lesson takes no mouse (LessonPilot.look): neither the aim nor the gimbal moves, the view stays as the
 * craft stands, and the page says once that there is nothing to steer (app/builtin/play.ts). Any other lesson is flown by
 * the pilot and its mouse turns the craft (lane fix-sonic-mouse).
 */
export function lessonHoldsStill(a: LessonAssists): boolean {
    return !a.autoArm && a.maxSpeedMps === 0 && a.maxClimbMps === 0 && a.maxYawDps === 0;
}

/** A source's channels (roll, pitch, throttle, yaw) as the pilot's intents, each with the deadband taken out. */
export function intentsOf(ch: ArrayLike<number>): GameKeys {
    const c = (v: number): number => applyDeadband(Math.max(-1, Math.min(1, v)), STICK_DEADBAND);
    return { forward: c(ch[1]), strafe: c(ch[0]), turn: c(ch[3]), lift: c(ch[2]) };
}

/** A flying intent: a stick moved, or the throttle pushed above START_LIFT (descending alone starts nothing). */
export function flyingIntent(k: GameKeys): boolean {
    return k.forward !== 0 || k.strafe !== 0 || k.turn !== 0 || k.lift > START_LIFT;
}

export class LessonPilot {
    readonly arm = new AutoArm();
    readonly game = new GameAssist();
    readonly help = new AltitudeHelp();
    private assists: LessonAssists;
    private readonly env: LessonEnv;
    private lastT = -1;
    private wasOn = false;
    private wasFlying = false;
    private rearm = false;
    private stopped = false;
    /** the ground below as last looked at (a radio's reports come faster than looks are made) */
    private readonly below = new GroundCache(LESSON_PROBE_EVERY_MS);
    /** the flight model's tick up to which its contacts were read (bumps()); -1: none yet */
    private bumpTick = -1;

    constructor(env: LessonEnv, assists: LessonAssists) {
        this.env = env;
        this.assists = assists;
        // installed over a flight whose motors run (Fly by Sound switched on in place, review SO-1): the motors stay on. A new
        // AutoArm starts 'off' and sends arm low, so the model disarmed in the air and the craft stopped (r11 y1-spy2.json)
        const sim = env.sim();
        if (assists.autoArm && sim && sim.armed && !sim.crashed) {
            this.arm.keepOn();
            this.wasOn = true;
        }
    }

    /** The lesson's assists now (a new lesson, the next step of one): caps and arming apply from the next frame. */
    setAssists(a: LessonAssists): void {
        this.assists = a;
        // a lesson that holds still starts from the craft's own heading and a level view (a tilt of the lesson before is not kept)
        if (lessonHoldsStill(a)) this.game.reset();
    }

    get current(): LessonAssists {
        return this.assists;
    }

    /** The lesson holds the craft still (lessonHoldsStill): the mouse is not taken. */
    get holdsStill(): boolean {
        return lessonHoldsStill(this.assists);
    }

    /**
     * The mouse while a lesson runs (play/game-pilot.ts GamePilot.look passes it on), already in degrees: the aim of the
     * GameAssist that flies the craft turns and its gimbal tilts, as the game scheme's do; the craft follows the aim. A lesson
     * that holds the craft still takes neither axis. Returns whether it was taken.
     */
    look(yawDeg: number, pitchDeg: number): boolean {
        if (this.holdsStill) return false;
        this.game.look(yawDeg, pitchDeg);
        return true;
    }

    /** A new life or a new scene: the loops start again from the craft's new state; the motors' wish stays. */
    resetFlight(): void {
        this.game.reset();
        this.help.reset();
        this.wasOn = false;
        this.below.reset();
        this.lastT = -1;
        this.bumpTick = -1;
    }

    /**
     * The bumps since the last frame (v0.13, M41-19): in a world whose flight model bumps (sim-core BumpRule 'slide', a
     * lesson world's), every contact it reported after bumpTick, oldest first, goes to the velocity loop with its surface's
     * normal (GameAssist.bump), so the loop lets go of that surface. A model with the drone's own contact is flown as v0.12
     * flew it. Contacts on the respawn platform are none (the bridge's rule: resting there is no touch). A new flight model
     * starts its ticks again: a tick behind the last one read starts the count again.
     */
    private bumps(sim: Sim): void {
        const ev = sim.events;
        if (sim.tick < this.bumpTick) this.bumpTick = -1;
        let first = ev.length;
        while (first > 0 && ev[first - 1].tick > this.bumpTick) first--;
        this.bumpTick = sim.tick;
        if (sim.p.bump !== 'slide' || sim.s[S.platOn] > 0) return;
        for (let i = first; i < ev.length; i++) {
            const e = ev[i];
            if (e.type === 'contact' && e.nx !== undefined && e.ny !== undefined && e.nz !== undefined) this.game.bump(e.nx, e.ny, e.nz, sim.s);
        }
    }

    /** A new source or a new lesson: nothing wanted, motors off until the first flying intent. */
    reset(): void {
        this.arm.reset();
        this.resetFlight();
        this.wasFlying = false;
        this.rearm = false;
        this.stopped = false;
    }

    private clearance(sim: Sim, tMs: number): number | null {
        return this.below.ask(tMs, () => this.env.ground(sim));
    }

    /** One frame (Controls.assist): the source's intents in `ch`, the channels to fly into out[0..4]. */
    apply(ch: ArrayLike<number>, out: Float32Array, tMs: number): void {
        const sim = this.env.sim();
        const dt = this.lastT < 0 ? 0 : (tMs - this.lastT) / 1000;
        this.lastT = tMs;
        if (!sim) {
            out[0] = 0; out[1] = 0; out[2] = -1; out[3] = 0; out[4] = -1;
            return;
        }
        const a = this.assists;
        const keys = intentsOf(ch);
        const paused = this.env.paused();
        const flying = flyingIntent(keys);
        let armCh: number;
        let holdLow: boolean;
        if (a.autoArm) {
            if ((flying && !this.wasFlying) || this.rearm) {
                this.arm.request();
                this.rearm = false;
            }
            const before = this.arm.state;
            const r = this.arm.step({ simArmed: sim.armed, crashed: sim.crashed, paused, now: tMs });
            // the model dropped out by itself (the gate let go: a hidden tab, a stale radio): ask again, no new input needed
            if (before === 'on' && this.arm.state === 'off' && !this.stopped) this.rearm = true;
            this.stopped = false;
            armCh = r.arm;
            holdLow = r.holdLow;
        } else {
            armCh = ch[4] > 0 ? 1 : -1;
            holdLow = false;
        }
        this.wasFlying = flying;
        const on = armCh > 0 && !holdLow && !sim.crashed;
        const step = paused ? 0 : dt;
        if (a.control === 'velocity') {
            this.game.caps = lessonCaps(a);
            this.bumps(sim);
            const sense = { p: sim.p, s: sim.s, groundM: this.clearance(sim, tMs) };
            // take-off: what is above too, so the hop off the ground stays in a low way (W17)
            if (on && !this.wasOn) this.game.liftoff(this.env.above ? { ...sense, ceilingM: this.env.above(sim) } : sense);
            const o = this.game.update(keys, sense, step, on);
            if (!paused && a.autoArm && this.game.landed) {
                this.arm.stop();
                this.stopped = true;
            }
            out[0] = o.roll;
            out[1] = o.pitch;
            out[2] = (on ? o.throttle : 0) * 2 - 1;
            out[3] = o.yaw;
        } else {
            // the flight mode itself flies: the pilot's sticks; the altitude help on the throttle with 'hold'
            out[0] = ch[0];
            out[1] = ch[1];
            out[3] = ch[3];
            if (!on) {
                out[2] = -1;
                this.help.reset();
            } else if (a.altitude === 'hold') {
                const vcap = lessonCaps(a).vertical;
                out[2] = this.help.follow(keys.lift !== 0 ? keys.lift * vcap : null, sim.p, sim.s, step) * 2 - 1;
            } else out[2] = ch[2];
        }
        this.wasOn = on;
        out[4] = armCh;
    }
}
