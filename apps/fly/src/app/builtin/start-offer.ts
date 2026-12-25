// "Offer this start to everyone" (lane p-start-server, decision 1; the pilots' queue N-20261023-0001). A pilot who kept a
// start of their own on a scan of the catalogue (start-here.ts, "Start here") can send it to the server as an OFFER:
// POST /api/starts {scene, v, p, yawDeg, release} (apps/api/server.py Handler._starts, starts.py check_offer). Nothing
// changes for anyone until the owner accepts it in the admin's Starts tab; the pilot's own start works for them at once.
// One offer a scan a browser a day, and the same pose is never sent twice: the browser keeps a small log of what it
// offered (localStorage OFFER_LOG_KEY, every access guarded; with storage blocked the server's own limits still hold).
import type { PilotStart } from '@gsfpv/prefs';
import { t } from '../../i18n';

/** the browser's log of offered starts, per scan */
export const OFFER_LOG_KEY = 'gsfpv.startOffers.v1';
/** one offer a scan a browser in this time (ms): the server's own 'today' limit is the same 24 h */
export const OFFER_DAY_MS = 24 * 3600 * 1000;
/** the public route (apps/api/server.py) */
export const OFFER_URL = '/api/starts';

/** the last start this browser offered on one scan, and when (ms since 1970) */
export interface OfferLogEntry { at: number; p: [number, number, number]; yawDeg: number; v: number }
export type OfferLog = Record<string, OfferLogEntry>;

/**
 * What an offer came to, each one a line of the start namespace (offerText):
 * sent (stored as an offer), same (this pose was offered already: not sent twice), today (one offer a scan a day),
 * the server's refusals the pilot can act on (wall, outside, version, unknown-scene, too-often), failed (anything else:
 * no network, a server error, a body the page did not make).
 */
export type OfferOutcome = 'sent' | 'same' | 'today' | 'wall' | 'outside' | 'version' | 'unknown-scene' | 'too-often' | 'failed';

/** what the offer needs from the page (the real ones in addStartHereRow; fakes in the tests) */
export interface OfferDeps {
    fetch(url: string, init: RequestInit): Promise<{ status: number; json(): Promise<unknown> }>;
    storage: Pick<Storage, 'getItem' | 'setItem'> | null;
    now(): number;
    release(): Promise<string>;
    /** called just before the offer is sent (the page says "Sending your start..."); never for one this browser does not send */
    sending?(): void;
}

/** the same pose, as the server keeps it (p to the mm, the heading to 0.01 degree) */
export function samePose(a: Pick<PilotStart, 'p' | 'yawDeg' | 'v'>, b: Pick<PilotStart, 'p' | 'yawDeg' | 'v'>): boolean {
    return a.v === b.v && Math.abs(a.yawDeg - b.yawDeg) < 0.005 && a.p.every((x, i) => Math.abs(x - b.p[i]!) < 0.0005);
}

/** why this browser does not send the offer: the same pose was offered (ever), or another one of this scan within a day */
export function offerBefore(log: OfferLog, scene: string, start: PilotStart, now: number): 'same' | 'today' | null {
    const last = log[scene];
    if (!last) return null;
    if (samePose(last, start)) return 'same';
    return now - last.at < OFFER_DAY_MS ? 'today' : null;
}

/** the log with this offer of `scene` noted */
export function noteOffer(log: OfferLog, scene: string, start: PilotStart, now: number): OfferLog {
    return { ...log, [scene]: { at: now, p: [start.p[0], start.p[1], start.p[2]], yawDeg: start.yawDeg, v: start.v } };
}

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** the log kept in this browser; a broken or blocked one is empty */
export function readOfferLog(storage: Pick<Storage, 'getItem'> | null): OfferLog {
    let raw: unknown = null;
    try { raw = JSON.parse(storage?.getItem(OFFER_LOG_KEY) ?? 'null'); } catch { return {}; }
    if (!raw || typeof raw !== 'object') return {};
    const out: OfferLog = {};
    for (const [scene, e] of Object.entries(raw as Record<string, unknown>)) {
        const o = e as Partial<OfferLogEntry> | null;
        if (o && fin(o.at) && fin(o.yawDeg) && fin(o.v) && Array.isArray(o.p) && o.p.length === 3 && o.p.every(fin)) {
            out[scene] = { at: o.at, p: [o.p[0]!, o.p[1]!, o.p[2]!], yawDeg: o.yawDeg, v: o.v };
        }
    }
    return out;
}

function writeOfferLog(storage: Pick<Storage, 'setItem'> | null, log: OfferLog): void {
    try { storage?.setItem(OFFER_LOG_KEY, JSON.stringify(log)); } catch { /* blocked storage: the server's limits hold */ }
}

const REFUSALS: Readonly<Record<string, OfferOutcome>> = {
    today: 'today', wall: 'wall', outside: 'outside', version: 'version', 'unknown-scene': 'unknown-scene', 'too-often': 'too-often'
};

/** the server's answer as an outcome (docs/wip/p-start-server.md, "The two requests") */
export function outcomeOf(status: number, body: unknown): OfferOutcome {
    const o = body && typeof body === 'object' ? (body as { ok?: unknown; same?: unknown; error?: unknown }) : {};
    if (o.ok === true && (status === 200 || status === 201)) return o.same === true ? 'same' : 'sent';
    return typeof o.error === 'string' ? REFUSALS[o.error] ?? 'failed' : 'failed';
}

/**
 * Offers `start` (the pilot's own on scan `scene`) to everyone. Not sent when this browser offered the same pose already,
 * or another start of this scan within a day. A stored offer, the same pose found by the server and the server's
 * 'today' are noted in the log, so the next press says so without asking the server again.
 */
export async function offerStart(scene: string, start: PilotStart, d: OfferDeps): Promise<OfferOutcome> {
    const log = readOfferLog(d.storage);
    const before = offerBefore(log, scene, start, d.now());
    if (before) return before;
    let outcome: OfferOutcome = 'failed';
    try {
        d.sending?.();
        const body = { scene, v: start.v, p: [start.p[0], start.p[1], start.p[2]], yawDeg: start.yawDeg, release: await d.release() };
        const r = await d.fetch(OFFER_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' });
        let answer: unknown = null;
        try { answer = await r.json(); } catch { /* not JSON: failed */ }
        outcome = outcomeOf(r.status, answer);
    } catch { /* offline: failed */ }
    if (outcome === 'sent' || outcome === 'same' || outcome === 'today') writeOfferLog(d.storage, noteOffer(log, scene, start, d.now()));
    return outcome;
}

/** the one line the page shows for an outcome (packages/i18n/locales/fly/start) */
export function offerText(o: OfferOutcome): string {
    return t(OFFER_KEYS[o]);
}

const OFFER_KEYS: Readonly<Record<OfferOutcome, string>> = {
    sent: 'start.offer.sent', same: 'start.offer.same', today: 'start.offer.today', wall: 'start.offer.wall', outside: 'start.offer.outside',
    version: 'start.offer.version', 'unknown-scene': 'start.offer.unknownScene', 'too-often': 'start.offer.tooOften', failed: 'start.offer.failed'
};
