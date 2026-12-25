type Current = () => boolean;
type Source = 'ztx' | 'supersplat' | 'local';
export function remoteSceneKey(kind: Exclude<Source, 'local'>, id: string): string;
export function selectScene(params: URLSearchParams, kind: Source, id?: string | null): void;
export function fileSceneKey(file: File): Promise<string>;
export function fileSceneKey(file: File, current: Current): Promise<string | null>;
export function offerLegacyCopy(prefixes: string[], oldId: string, newId: string, message: string): void;
export function sceneRequests(): {
    begin(): Current;
    run(current: Current, task: () => Promise<boolean>): Promise<boolean>;
};
export function sceneFileUrl(): { replace(file: File | null): string | null; release(): void };
