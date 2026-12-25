// The product's name and versions shown on the start page (and reusable wherever the build names itself).
// APP_VERSION comes from apps/fly/package.json so a release bump never has to be repeated in source.
import pkg from '../package.json';
import { BRAND } from './scene-facts';

/** Product name shown on the start page / title. */
export const APP_NAME: string = BRAND;
/** The fly app's version (apps/fly/package.json). */
export const APP_VERSION: string = pkg.version;
/** Upstream project this local fork is based on. */
export const FORK_OF = 'ShramkoGSFPV';
/** Upstream repository, linked from the start page. */
export const FORK_OF_URL = 'https://github.com/AndriiShramko/ShramkoGSFPV';
/** Local fork author, linked to Bilibili from the start page. */
export const AUTHOR = 'KylinFPV';
export const AUTHOR_URL = 'https://space.bilibili.com/36780014';
/** Upstream app version at the import baseline (d1016c4: upstream main 2026-12-22, apps/fly/package.json 0.1.0). */
export const FORK_OF_VERSION = '0.1.0';
/** Date of the upstream snapshot the fork is based on. */
export const FORK_OF_DATE = '2026-12-22';
