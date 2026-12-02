import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FaultListSave } from "./types.ts";

/** A fault list can quote source text, so only the user may read the file. */
const OUTPUT_FILE_MODE = 0o600;

/** pi's own output files use the same prefix and random suffix shape. */
function faultListPath(): string {
    return join(tmpdir(), `pi-syntax-guard-${randomBytes(8).toString("hex")}.txt`);
}

/**
 * Saves a fault list the block could not carry inline.
 *
 * This mirrors how pi hands over truncated tool output: the full text goes to a
 * file under the OS temp directory, and the model is told the path.
 *
 * @param content The complete list, one fault per line.
 * @returns The path, or why it could not be written; never throws.
 * @throws Never.
 */
export async function saveFaultList(content: string): Promise<FaultListSave> {
    const path = faultListPath();
    try {
        // `wx` never follows a link someone else placed at the path.
        await writeFile(path, `${content}\n`, { mode: OUTPUT_FILE_MODE, flag: "wx" });
        return { kind: "saved", path };
    } catch (error) {
        return { kind: "failed", error: error instanceof Error ? error.message : String(error) };
    }
}
