// Input (A.8). Owner: W2-3. The stick mode (1..4, @gsfpv/input stick-mode.ts) maps the on-screen sticks and a game
// controller's sticks, and draws every stick; a radio's channels stay by function. v0.2 kept it in its own storage key (migrated, see migrate.ts).
import type { SettingDef } from '../schema';

export const INPUT_DEFS: readonly SettingDef[] = [
    { id: 'input.stickMode', group: 'input', scope: 'global', type: 'enum', options: ['1', '2', '3', '4'], default: '2', apply: 'live', shown: ['controls'], status: 'shipped', since: 1, items: [1] }
];
