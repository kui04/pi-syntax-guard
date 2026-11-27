import type { Prediction, TextEdit } from "./types.ts";

const BYTE_ORDER_MARK = "\uFEFF";

function toLF(text: string): string {
    return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

/**
 * Normalizes text the way pi's edit tool does before counting matches.
 *
 * Kept identical on purpose: a count that differs from the edit tool would let
 * the guard predict a write the tool rejects, or miss one it performs.
 */
function normalizeForFuzzyMatch(text: string): string {
    return text
        .normalize("NFKC")
        .split("\n")
        .map((line) => line.trimEnd())
        .join("\n")
        .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
        .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
        .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, "-")
        .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ");
}

function fuzzyOccurrences(content: string, oldText: string): number {
    const needle = normalizeForFuzzyMatch(oldText);
    if (needle.length === 0) {
        return Number.POSITIVE_INFINITY;
    }
    return normalizeForFuzzyMatch(content).split(needle).length - 1;
}

function unpredictable(): Prediction {
    return { kind: "unpredictable", reason: "edits-unpredictable" };
}

interface Match {
    readonly index: number;
    readonly length: number;
    readonly newText: string;
}

/**
 * Parses the `edits` payload of an `edit` call.
 *
 * The tool schema already validated the shape, but the guard must not throw
 * when a model sends a malformed payload, so this parser re-checks it.
 *
 * @param rawValue `edits` value from the tool input.
 * @returns The parsed edits, or `undefined` when the payload is not usable.
 * @throws Never.
 */
export function toTextEdits(rawValue: unknown): readonly TextEdit[] | undefined {
    if (!Array.isArray(rawValue) || rawValue.length === 0) {
        return undefined;
    }

    const edits: TextEdit[] = [];
    for (const item of rawValue) {
        if (typeof item !== "object" || item === null) {
            return undefined;
        }
        const record = item as Record<string, unknown>;
        const oldText = record.oldText;
        const newText = record.newText;
        if (typeof oldText !== "string" || typeof newText !== "string") {
            return undefined;
        }
        edits.push({ oldText, newText });
    }
    return edits;
}

/**
 * Predicts the file content an `edit` call will write.
 *
 * Mirrors pi's edit semantics: every `oldText` matches the original content,
 * edits apply to the original rather than incrementally, and a match must be
 * unique after pi's fuzzy normalization and must not overlap another edit.
 * Anything outside that subset is unpredictable, and the call is allowed.
 *
 * @param original Current file content, as read from disk.
 * @param edits Parsed edits, already non-empty.
 * @returns The predicted content normalized to LF, or why it cannot be predicted.
 * @throws Never.
 */
export function predictEditContent(original: string, edits: readonly TextEdit[]): Prediction {
    const content = toLF(
        original.startsWith(BYTE_ORDER_MARK) ? original.slice(BYTE_ORDER_MARK.length) : original,
    );

    const matches: Match[] = [];
    for (const edit of edits) {
        const oldText = toLF(edit.oldText);
        const index = content.indexOf(oldText);
        if (oldText.length === 0 || index === -1) {
            return unpredictable();
        }
        if (fuzzyOccurrences(content, oldText) > 1) {
            return unpredictable();
        }
        matches.push({ index, length: oldText.length, newText: toLF(edit.newText) });
    }

    const ordered = [...matches].sort((left, right) => left.index - right.index);
    for (let position = 1; position < ordered.length; position += 1) {
        const previous = ordered[position - 1];
        const current = ordered[position];
        if (previous === undefined || current === undefined) {
            return unpredictable();
        }
        if (previous.index + previous.length > current.index) {
            return unpredictable();
        }
    }

    let predicted = content;
    for (let position = ordered.length - 1; position >= 0; position -= 1) {
        const match = ordered[position];
        if (match === undefined) {
            return unpredictable();
        }
        predicted =
            predicted.slice(0, match.index) +
            match.newText +
            predicted.slice(match.index + match.length);
    }

    if (predicted === content) {
        return unpredictable();
    }
    return { kind: "predicted", content: predicted };
}
