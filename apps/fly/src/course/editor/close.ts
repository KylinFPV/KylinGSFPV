// Lane m87-exit (the owner's message 87: "I press Exit and it does not exit, the panel just stays"): the editor closes
// step by step and every step runs, even when one before it throws. Before, closeEdit cleared the editor's state first
// and removed the top bar near the end: a throw in between (view.dispose(), R-0002) left the bar on the screen for good,
// and every later Exit press stopped at the editor's `!ed` guard. The caller lists the top bar first, so the flight's
// screen is back whatever fails after it.

/** One named step of closing the editor (`name`: what the log line says when it throws) */
export interface CloseStep {
    readonly name: string;
    readonly run: () => void;
}

/** where a step's throw is told: console.error, which also puts it in the pilot's report (app/diagnostics.ts) */
export type CloseLog = (step: string, error: unknown) => void;

const logToConsole: CloseLog = (step, error) => console.error(`course editor: closing, step '${step}' failed`, error);

/** Runs every step in order; a throw is logged and the next step runs. Returns the names of the steps that threw. */
export function closeInOrder(steps: readonly CloseStep[], log: CloseLog = logToConsole): string[] {
    const failed: string[] = [];
    for (const s of steps) {
        try {
            s.run();
        } catch (e) {
            failed.push(s.name);
            try {
                log(s.name, e);
            } catch {
                /* a log that throws does not stop the close */
            }
        }
    }
    return failed;
}
