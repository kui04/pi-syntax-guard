import { basename, isAbsolute, relative } from "node:path";
import type {
    AbsolutePath,
    BlockReason,
    FaultListSave,
    FaultReport,
    FaultSpill,
    FaultSummary,
    RelativePath,
    StagedWrite,
} from "./types.ts";

/** Fault lines the model reads inline; the rest go to a file it can read. */
export const MAX_INLINE_FAULTS = 20;

/** How the display model ends a list that stopped before the end of the file. */
export const PARTIAL_FAULTS_NOTE = "... more faults exist";

/**
 * Shortens a resolved file path against the session cwd.
 *
 * The result is never absolute, even when the file lies outside the cwd or on
 * another drive, so an absolute path cannot reach the model or the TUI.
 *
 * @param cwd Absolute session working directory.
 * @param path Already resolved file path.
 * @returns A branded relative path.
 * @throws Never: an unusable `relative()` result falls back to the file name.
 */
export function toRelativePath(cwd: string, path: AbsolutePath): RelativePath {
    const shortened = relative(cwd, path);
    const usable = shortened !== "" && !isAbsolute(shortened) ? shortened : basename(path);
    // Casts once, after `relative()` and `basename()` prove the value is non-absolute.
    return (usable === "" ? "." : usable) as RelativePath;
}

/**
 * Converts parser faults into the single display model shared by the model text and the TUI.
 *
 * @param cwd Absolute session working directory.
 * @param path Already resolved file path.
 * @param report Faults from a completed parse, complete or partial.
 * @returns The relative path, the faults, and whether more exist.
 * @throws Never.
 */
export function toFaultSummary(cwd: string, path: AbsolutePath, report: FaultReport): FaultSummary {
    return {
        path: toRelativePath(cwd, path),
        completeness: report.kind,
        faults: report.faults,
    };
}

/** `path:line:column`, the part of a line both views share. */
export function faultLabel(summary: FaultSummary, line: number, column: number): string {
    return `${summary.path}:${line}:${column}`;
}

/** One `path:line:column  detail` line per fault, in document order. */
function faultLines(summary: FaultSummary): string[] {
    return summary.faults.map((fault) => {
        const position = faultLabel(summary, fault.position.line, fault.position.column);
        return `${position}  ${fault.detail}`;
    });
}

/**
 * Serializes every fault, one per line, for the file the model can read.
 *
 * @param summary A guard block's structured view.
 * @returns One line per fault.
 * @throws Never.
 */
export function serializeFaultLines(summary: FaultSummary): string {
    return faultLines(summary).join("\n");
}

function spillNote(shown: number, total: number, spill: FaultSpill): string {
    switch (spill.kind) {
        case "saved":
            return `[Showing ${shown} of ${total}. Full list: ${spill.path}]`;
        case "failed":
            return `[Showing ${shown} of ${total}. Could not save the full list: ${spill.error}]`;
        case "inline":
            return `[Showing ${shown} of ${total}]`;
    }
}

/**
 * Serializes the display model into model-facing block reason text.
 *
 * Every fault reaches the model: the first {@link MAX_INLINE_FAULTS} lines are
 * inline, and a longer list is saved to a file whose path ends the block.
 *
 * @param summary A guard block's structured view.
 * @param spill Where the overflow list went; `inline` when nothing overflowed.
 * @param staged Content copy the model can repair in place, when one was saved.
 * @returns One line per shown fault, plus the overflow, partial, and staged notes.
 * @throws Never.
 */
export function formatBlockedCall(
    summary: FaultSummary,
    spill: FaultSpill,
    staged?: StagedWrite,
): BlockReason {
    const lines = faultLines(summary);
    const shown = lines.slice(0, MAX_INLINE_FAULTS);
    if (lines.length > shown.length) {
        shown.push(spillNote(shown.length, lines.length, spill));
    }
    if (summary.completeness === "partial") {
        shown.push(PARTIAL_FAULTS_NOTE);
    }
    if (staged !== undefined) {
        shown.push(`[Staged copy: ${staged.path}. Fix it there, then copy it back.]`);
    }
    return shown.join("\n") as BlockReason;
}

/**
 * Decides where the full fault list goes.
 *
 * A short list fits inline. A long one goes to a file, so the model can still
 * read every fault without spending its context on hundreds of lines.
 *
 * @param summary Structured view of the block.
 * @param save Effect that writes the overflow list; injected so tests stay in-process.
 * @returns `inline` when nothing overflowed, else the save result.
 * @throws Never: a failed save becomes a reported `failed` spill.
 */
export async function spillFaults(
    summary: FaultSummary,
    save: (content: string) => Promise<FaultListSave>,
): Promise<FaultSpill> {
    if (summary.faults.length <= MAX_INLINE_FAULTS) {
        return { kind: "inline" };
    }
    const result = await save(serializeFaultLines(summary));
    return result.kind === "saved"
        ? { kind: "saved", path: result.path }
        : { kind: "failed", error: result.error };
}
