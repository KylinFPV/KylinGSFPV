// The game scheme at run time (docs/wip/v09-b.md; the owner's message 22, item 1): what the keyboard and the
// mouse send when prefs input.play is 'easy' and the keyboard is the input. One per page (app/input.ts
// InputHost.game); a radio, a gamepad, a HID device and the touch sticks never go through it (touch has
// EasyPilot, play/easy.ts).
//
// Each frame: AutoArm decides the arm channel (no switch: a flying key starts the motors), GameAssist
// (play/game.ts) turns the keys and the mouse into sticks, and the frame goes through Controls and its arm
// gate like every source's. The model only ever sees channels, so the flight log replays without any of this.

import type { Controls } from '../controls';
import type { FlightSession } from '../session';
import { AutoArm } from './assist';
import { GameAssist } from './game';
import type { GameKeys, GameSpeed } from './game';
import { GroundCache, groundClearance } from './ground';
import type { LessonPilot } from './lesson-pilot';

/** What the game scheme reads around it: the flight on screen now (a scene switch replaces it) and the speed setting. */
export interface GameEnv {
    session(): FlightSession;
    /** prefs input.gameSpeed */
    speed(): GameSpeed;
}

/** The ground below is looked at this often, ms (a probe is a sweep through the scan's collision; play/ground.ts GroundCache). */
export const PROBE_EVERY_MS = 33;

export class GamePilot {
    readonly arm = new AutoArm();
    readonly game = new GameAssist();
    /** the throttle stick (0..1) sent last (tests, the bench's hook) */
    throttleSent = 0;
    private lastT = -1;
    private wasOn = false;
    private readonly below = new GroundCache(PROBE_EVERY_MS);
    private ch = new Float32Array([0, 0, -1, 0, -1, 0, 0, 0]);
    private readonly controls: Controls;
    private readonly env: GameEnv;
    /**
     * A Fly by Sound lesson runs (v0.12, play/lesson-pilot.ts, set by app/input.ts): the keys go on as the pilot's
     * intents (strafe, forward, lift, turn on the stick channels) for the lesson pilot to fly; nothing is flown here.
     */
    intents = false;
    /**
     * The lesson pilot while a lesson runs (set with `intents` by app/input.ts setLesson), else null. It flies the craft with
     * its own GameAssist, so the mouse goes there (look()) and the camera follows that one's aim and gimbal (aimer); before
     * lane fix-sonic-mouse the mouse turned this pilot's idle GameAssist and the craft never turned (the owner's message 84).
     */
    lesson: LessonPilot | null = null;

    constructor(controls: Controls, env: GameEnv) {
        this.controls = controls;
        this.env = env;
    }

    /** The clearance above the ground below as last looked at, m (null: none within reach); for the bench's hook. */
    get groundM(): number | null {
        return this.below.value;
    }

    /** A new life or a new scene: the height to hold, the integrals and the aim start again from the craft's new state. */
    resetFlight(): void {
        this.game.reset();
        this.wasOn = false;
        this.below.reset();
        this.lastT = -1;
    }

    /** A new input source: nothing wanted, motors off until the first flying key. */
    reset(): void {
        this.arm.reset();
        this.resetFlight();
        this.throttleSent = 0;
    }

    /**
     * Mouse movement in degrees (play/game.ts mouseToAim): the aim of the assist that flies turns, the camera gimbal tilts.
     * Returns false when a lesson that holds the craft still did not take it (LessonPilot.look).
     */
    look(yawDeg: number, pitchDeg: number): boolean {
        if (this.lesson) return this.lesson.look(yawDeg, pitchDeg);
        this.game.look(yawDeg, pitchDeg);
        return true;
    }

    /** The GameAssist that flies the keyboard's intents now, whose aim and gimbal the camera follows: the lesson pilot's, else this one. */
    get aimer(): GameAssist {
        return this.lesson ? this.lesson.game : this.game;
    }

    /** The clearance above the ground below, looked at no more often than PROBE_EVERY_MS. */
    private clearance(s: FlightSession, tMs: number): number | null {
        return this.below.ask(tMs, () => groundClearance(s.sim.contactWorld, s.sim.s, s.sim.p));
    }

    /** Sends one frame through Controls (and its arm gate) at page time `tMs`. */
    send(keys: GameKeys, tMs: number): void {
        if (this.intents) {
            const ch = this.ch;
            ch[0] = keys.strafe;
            ch[1] = keys.forward;
            ch[2] = keys.lift;
            ch[3] = keys.turn;
            ch[4] = -1;
            ch[5] = 0;
            this.controls.channels(ch, tMs);
            return;
        }
        const s = this.env.session();
        const sim = s.sim as FlightSession['sim'] | undefined;
        const dt = this.lastT < 0 ? 0 : (tMs - this.lastT) / 1000;
        this.lastT = tMs;
        // no model (a scene switch, or the scene list after a cancelled load: the session before is let go): nothing
        // flies this frame, as EasyPilot.send (ux4b: every key frame threw "reading 'armed'" while the list stood)
        if (!sim) return;
        const a = this.arm.step({ simArmed: sim.armed, crashed: sim.crashed, paused: s.paused, now: tMs });
        const on = !a.holdLow && !sim.crashed;
        this.game.speed = this.env.speed();
        const sense = { p: sim.p, s: sim.s, groundM: this.clearance(s, tMs) };
        if (on && !this.wasOn) this.game.liftoff(sense);
        this.wasOn = on;
        // a paused flight takes no time: the same sticks again, the integrals wait
        const o = this.game.update(keys, sense, s.paused ? 0 : dt, on);
        if (!s.paused && this.game.landed) this.arm.stop();
        const thr = on ? o.throttle : 0;
        this.throttleSent = thr;
        const ch = this.ch;
        ch[0] = o.roll;
        ch[1] = o.pitch;
        ch[2] = thr * 2 - 1;
        ch[3] = o.yaw;
        ch[4] = a.arm;
        ch[5] = 0; // Controls writes the mode: angle, whatever the pilot chose (the velocity loop commands tilts)
        this.controls.channels(ch, tMs);
    }
}
