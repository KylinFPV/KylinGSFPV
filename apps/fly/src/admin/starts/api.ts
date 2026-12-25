// The Starts tab's door to the server (apps/api/starts_admin.py): the offers with the scans' accepted starts, Accept (with the
// corrected numbers of Edit), Reject, and back to the scan's own start. Accept and back write the catalogue DRAFT; the Scenes tab's
// Publish makes them live. No DOM and no i18n here.
import type { AdminClient } from '../api';
import type { DefaultStart, StartsState } from './model';

const sid = (id: string): string => encodeURIComponent(id);

export class StartsAdminClient {
    constructor(private readonly api: AdminClient) {}

    state(): Promise<StartsState> {
        return this.api.get<StartsState>('starts');
    }

    accept(id: string, body: { p?: number[]; yawDeg?: number }): Promise<{ ok: true; id: string; scene: string; defaultStart: DefaultStart | null }> {
        return this.api.post(`starts/${sid(id)}/accept`, body);
    }

    reject(id: string): Promise<{ ok: true; id: string; scene: string }> {
        return this.api.post(`starts/${sid(id)}/reject`, { confirm: true });
    }

    /** the draft's scan loses its accepted start: it begins at its own start again once published */
    own(scene: string): Promise<{ ok: true; scene: string; removed: boolean }> {
        return this.api.post(`starts/own/${sid(scene)}`, { confirm: true });
    }
}
