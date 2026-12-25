// The published catalogue's defaultCourse reaches the page (lane m87-default-page S3: the reader dropped the field, so
// the scene's default course never loaded). docs/wip/t6-plan.md "Contract: the scene's default course".
import { describe, expect, it } from 'vitest';
import { CATALOG_SCENE_FIELDS, readCatalog, readScene } from '../src/catalog';

const base = { id: 'd752c7bd', title: 'A dead city' };

describe('CatalogScene.defaultCourse', () => {
    it('keeps a course id of the same scene', () => {
        expect(readScene({ ...base, defaultCourse: 'd752c7bd-82adfc8d' })?.defaultCourse).toBe('d752c7bd-82adfc8d');
        const cat = readCatalog({ collections: [], scenes: [{ ...base, defaultCourse: 'd752c7bd-82adfc8d' }] });
        expect(cat?.scenes[0].defaultCourse).toBe('d752c7bd-82adfc8d');
    });
    it('drops an absent, malformed or another scene\'s id', () => {
        expect(readScene(base)?.defaultCourse).toBeUndefined();
        expect(readScene({ ...base, defaultCourse: 7 })?.defaultCourse).toBeUndefined();
        expect(readScene({ ...base, defaultCourse: 'd752c7bd-xyz' })?.defaultCourse).toBeUndefined();
        expect(readScene({ ...base, defaultCourse: '39e63ce9-82adfc8d' })?.defaultCourse).toBeUndefined();
    });
    it('is one of the listed fields (the admin names it with admin.key.defaultCourse)', () => {
        expect(CATALOG_SCENE_FIELDS).toContain('defaultCourse');
    });
});
