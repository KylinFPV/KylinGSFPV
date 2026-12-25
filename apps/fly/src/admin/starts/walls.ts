// The walls of one scan version for the Starts tab: read the way the flight page reads them (session/loader.ts wallsPlaces: the walls
// SuperSplat ships beside the scan first, then the ones this site publishes under /walls/<scene>/v<N>/), with the scan's camera for
// its own start. Read in the admin's browser only (the admin's CSP allows this site and the scene CDN); nothing is uploaded.
import { fetchVoxelCollision } from '@gsfpv/collision';
import type { Collision } from '@gsfpv/collision';
import { headingFromCamera, resolveScene } from '@gsfpv/scenes';
import { ownStartOf } from './model';

/** A scan version's walls and its own start, or null parts when they could not be read. */
export interface ScanWalls {
    readonly col: Collision | null;
    /** the scan's own start [x, y, z, heading], null when the walls or the scan's camera could not be read */
    readonly own: readonly [number, number, number, number] | null;
}

/** this site's published walls of a scan version (session/loader.ts publishedWallsUrl, the same path) */
export function publishedWallsPath(scene: string, version: number): string {
    return `/walls/${encodeURIComponent(scene)}/v${version}/scene.voxel.json`;
}

export async function loadScanWalls(scene: string, version: number): Promise<ScanWalls> {
    const rs = await resolveScene(scene).catch(() => null);
    const same = rs !== null && rs.version === version;
    const urls = [...(same && rs.collisionUrl ? [rs.collisionUrl] : []), `${location.origin}${publishedWallsPath(scene, version)}`];
    let col: Collision | null = null;
    for (const url of urls) {
        try {
            col = (await fetchVoxelCollision(url)).collision;
            break;
        } catch { /* the next place */ }
    }
    if (!col) return { col: null, own: null };
    // the camera belongs to the version SuperSplat serves now; an offer of an older version has no own start to measure from
    const own = same ? ownStartOf(col, rs.camera, rs.camera ? headingFromCamera(rs.camera) : 0) : null;
    return { col, own };
}
