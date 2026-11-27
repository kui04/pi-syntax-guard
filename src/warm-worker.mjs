import { parentPort, workerData } from "node:worker_threads";
import { downloadedLanguages, prefetch } from "@xberg-io/tree-sitter-language-pack";

/**
 * Warms grammars off the main thread. The first call on a machine downloads a
 * 23.7 MB platform bundle, so this file must stay a standalone ES module that
 * both Node and Bun can start without a transpiler.
 *
 * workerData: { languages: string[] }
 */
const { languages } = workerData ?? {};

try {
    prefetch(languages ?? []);
    parentPort?.postMessage({ ok: true, languages: downloadedLanguages() });
} catch (error) {
    parentPort?.postMessage({
        ok: false,
        message: error instanceof Error ? error.message : String(error),
    });
}
