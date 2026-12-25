// Public candidate: no analytics collector or upstream measurement ID is configured.
export const GA_ID = '';
export const CONSENT_KEY = 'kylingsfpv_consent';
export function gaEvent(_name: string, _params: Record<string, string | number | boolean | undefined> = {}): boolean { return false; }
export function gaParams(p: Record<string, string | number | boolean>): Record<string, string | number | boolean> { return { ...p }; }
export function openConsent(): void { /* No analytics are collected. */ }
export function consentSettingsShown(): boolean { return false; }
export function startAnalytics(_testPage: boolean): void { /* No analytics are collected. */ }
