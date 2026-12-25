// Featured Zhitianxia models for the start page: the public list Zhitianxia AI shows on its own home
// (GET /api/public/models/featured; no key, CORS reflects the page origin). Any failure returns an
// empty list, so the start page keeps working with its paste field alone.
import { ZTX_ID_RE } from '@gsfpv/scenes';

/** Public link of a model (what the start page hands to parseZtxId: never an ambiguous bare id). */
export const ZTX_MODEL_URL = 'https://3d.explorerglobal.cn/model/';

export interface ZtxFeaturedModel {
    id: string;
    name?: string | null;
    cover_image?: string | null;
    user?: { nickname?: string | null } | null;
}

const FEATURED_API = 'https://model-api.explorerglobal.cn/api/public/models/featured';

export async function loadZtxFeatured(limit = 12, fetchFn: typeof fetch = fetch): Promise<ZtxFeaturedModel[]> {
    try {
        const r = await fetchFn(`${FEATURED_API}?skip=0&limit=${limit}`, { signal: AbortSignal.timeout(6000) });
        if (!r.ok) return [];
        const doc = (await r.json()) as { succ?: unknown; data?: unknown };
        if (doc?.succ !== true || !Array.isArray(doc.data)) return [];
        return (doc.data as ZtxFeaturedModel[])
            .filter((m) => typeof m?.id === 'string' && ZTX_ID_RE.test(m.id))
            .slice(0, limit);
    } catch {
        return [];
    }
}
