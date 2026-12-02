import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { AbsolutePath, StagedWrite } from "./types.ts";

/**
 * A blocked write is only staged when re-sending it is expensive. Below this
 * size the model can simply correct the call, and a stray file would only add
 * noise.
 */
export const MIN_STAGED_BYTES = 2000;

/** Staged content can quote source text, so only the user may read the file. */
const STAGED_FILE_MODE = 0o600;

/**
 * Saves the content of a blocked `write` so the model can repair it in place.
 *
 * The file keeps the target's base name, so the guard still picks the right
 * grammar when the model edits the staged copy.
 *
 * @param path File the blocked call would have written.
 * @param content Candidate content that failed to parse.
 * @returns The staged path, or `undefined` when the write was too small or could not be saved.
 * @throws Never.
 */
export async function stageWrite(
    path: AbsolutePath,
    content: string,
): Promise<StagedWrite | undefined> {
    if (Buffer.byteLength(content, "utf8") < MIN_STAGED_BYTES) {
        return undefined;
    }

    try {
        const directory = await mkdtemp(join(tmpdir(), "pi-syntax-guard-"));
        const staged = join(directory, basename(path));
        // `wx` never follows a link someone else placed at the path.
        await writeFile(staged, content, { mode: STAGED_FILE_MODE, flag: "wx" });
        return { path: staged };
    } catch {
        return undefined;
    }
}
