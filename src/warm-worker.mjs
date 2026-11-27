import { parentPort, workerData } from "node:worker_threads";
import { downloadedLanguages, prefetch } from "@xberg-io/tree-sitter-language-pack";

/**
 * Warms grammars off the main thread. The first call on a machine downloads a
 * 23.7 MB platform bundle, so this file must stay a standalone ES module that
 * both Node and Bun can start without a transpiler.
 *
 * workerData: { languages: string[], cacheDir?: string }
 */
const { languages, cacheDir } = workerData ?? {};

if (cacheDir) {
    const { configure } = await import("@xberg-io/tree-sitter-language-pack");
    configure({ cacheDir });
}

try {
    prefetch(languages ?? []);
    parentPort?.postMessage({ ok: true, languages: downloadedLanguages() });
} catch (error) {
    parentPort?.postMessage({
        ok: false,
        message: error instanceof Error ? error.message : String(error),
    });
}
