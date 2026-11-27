import type { AbsolutePath, BlockReason, SyntaxFaults } from "./types.ts";

/** Faults beyond this count add no actionable detail and only cost context. */
const MAX_LISTED_FAULTS = 5;

/**
 * Formats the model-facing block reason.
 *
 * @param path File the call would have written.
 * @param faults Non-empty fault list, so a block always states a position.
 * @returns Text that names the file, the first position, and every listed fault.
 * @throws Never.
 */
export function formatBlockedCall(path: AbsolutePath, faults: SyntaxFaults): BlockReason {
    const listed = faults
        .slice(0, MAX_LISTED_FAULTS)
        .map(
            (fault) => `  ${path}:${fault.position.line}:${fault.position.column}  ${fault.detail}`,
        );
    const hidden = faults.length - listed.length;
    const more = hidden > 0 ? `\n  ... and ${hidden} more` : "";

    return [
        "pi-syntax-guard blocked this call: the result would not parse.",
        "",
        `${listed.join("\n")}${more}`,
        "",
        "The file on disk is unchanged. Fix the syntax and call the tool again.",
    ].join("\n") as BlockReason;
}
