import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { KnownLanguage } from "./types.ts";

/** A download on a slow link still fits; a stuck worker must not leak. */
const WARM_TIMEOUT_MS = 120_000;

/** Result of one warm-up attempt. */
export type WarmOutcome =
    | { readonly kind: "warmed"; readonly languages: readonly string[] }
    | { readonly kind: "failed"; readonly message: string }
    | { readonly kind: "skipped"; readonly reason: "no-languages" | "worker-unavailable" };

/** The slice of `Worker` the warm-up uses, so tests can fake the thread boundary. */
export interface WarmWorker {
    on(event: "message", handler: (message: unknown) => void): void;
    on(event: "error", handler: (error: Error) => void): void;
    on(event: "exit", handler: (code: number) => void): void;
    terminate(): Promise<number> | undefined;
}

/** Starts the worker; injected so tests never spawn a thread. */
export type WarmWorkerFactory = (entry: string, languages: readonly string[]) => WarmWorker;

/**
 * Absolute path of the worker entry.
 *
 * The worker is a plain `.mjs` file because jiti does not transpile worker
 * entry points, and it sits next to the extension in the published package.
 *
 * @throws Never.
 */
export function warmWorkerPath(): string {
    return join(dirname(fileURLToPath(import.meta.url)), "warm-worker.mjs");
}

function startWorker(entry: string, languages: readonly string[]): WarmWorker {
    return new Worker(entry, { workerData: { languages: [...languages] } });
}

function isStringArray(value: unknown): value is readonly string[] {
    return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function readOutcome(message: unknown): WarmOutcome {
    if (typeof message !== "object" || message === null) {
        return { kind: "failed", message: "worker sent an unexpected message" };
    }
    const record = message as Record<string, unknown>;
    if (record.ok === true) {
        const languages = record.languages;
        return { kind: "warmed", languages: isStringArray(languages) ? languages : [] };
    }
    const text = record.message;
    return { kind: "failed", message: typeof text === "string" ? text : "worker failed" };
}

/**
 * Downloads and loads the grammars for the given languages in a worker thread.
 *
 * The first call on a machine fetches a 23.7 MB platform bundle, so this must
 * never run on the main thread. Callers treat every failure as a warning.
 *
 * @param languages Guarded languages to warm; an empty list is a no-op.
 * @param createWorker Thread boundary; tests pass a fake.
 * @returns What happened, so the caller can notify the user once.
 * @throws Never.
 */
export function warmLanguages(
    languages: readonly KnownLanguage[],
    createWorker: WarmWorkerFactory = startWorker,
): Promise<WarmOutcome> {
    if (languages.length === 0) {
        return Promise.resolve({ kind: "skipped", reason: "no-languages" });
    }

    return new Promise<WarmOutcome>((resolve) => {
        const state: { settled: boolean; timer?: ReturnType<typeof setTimeout> } = {
            settled: false,
        };
        let worker: WarmWorker;

        const finish = (outcome: WarmOutcome): void => {
            if (state.settled) {
                return;
            }
            state.settled = true;
            if (state.timer !== undefined) {
                clearTimeout(state.timer);
            }
            void worker.terminate();
            resolve(outcome);
        };

        try {
            worker = createWorker(warmWorkerPath(), languages);
        } catch {
            resolve({ kind: "skipped", reason: "worker-unavailable" });
            return;
        }

        state.timer = setTimeout(() => {
            finish({ kind: "failed", message: "warm-up timed out" });
        }, WARM_TIMEOUT_MS);

        worker.on("message", (message) => {
            finish(readOutcome(message));
        });
        worker.on("error", (error) => {
            finish({ kind: "failed", message: error.message });
        });
        worker.on("exit", (code) => {
            finish({ kind: "failed", message: `worker exited with code ${code}` });
        });
    });
}
