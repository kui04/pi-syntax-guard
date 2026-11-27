import { Buffer } from "node:buffer";
import {
    downloadedLanguages,
    getParser,
    type Node as SitterNode,
    type Parser,
} from "@xberg-io/tree-sitter-language-pack";
import type {
    Candidate,
    KnownLanguage,
    SyntaxFault,
    SyntaxFaults,
    SyntaxVerdict,
} from "./types.ts";

/** Faults beyond this count add no value: the model needs the first few, not all 371. */
const MAX_REPORTED_FAULTS = 20;

/** Longest error excerpt quoted back to the model. */
const MAX_EXCERPT_LENGTH = 60;

/** What one parse attempt produced. */
export type ParserOutcome =
    | { readonly kind: "valid" }
    | { readonly kind: "invalid"; readonly faults: SyntaxFaults }
    | { readonly kind: "cancelled" }
    | { readonly kind: "failed"; readonly message: string };

/**
 * The native parser, narrowed to what the guard needs. Tests replace this port
 * with a fake so the guard logic never depends on a downloaded grammar.
 */
export interface ParserPort {
    /** Languages whose grammar is present locally. Must not touch the network. */
    cachedLanguages(): ReadonlySet<string>;
    /** Parses content with a wall-clock budget. Never throws. */
    parse(language: KnownLanguage, content: string, timeoutMs: number): ParserOutcome;
}

/** Size and time limits taken from the guard configuration. */
export interface ParseLimits {
    readonly maxFileBytes: number;
    readonly parseTimeoutMs: number;
}

/**
 * Converts 0-based tree-sitter positions into 1-based source positions.
 *
 * @param row Zero-based row from the parse tree.
 * @param column Zero-based byte column from the parse tree.
 * @returns The position a model reads as `line:column`.
 */
export function toSourcePosition(
    row: number,
    column: number,
): { readonly line: number; readonly column: number } {
    return { line: row + 1, column: column + 1 };
}

function excerpt(content: string, node: SitterNode): string {
    const [firstLine = ""] = content.slice(node.startByte(), node.endByte()).split("\n");
    const trimmed = firstLine.trim();
    if (trimmed.length === 0) {
        return "unexpected syntax";
    }
    const quoted =
        trimmed.length > MAX_EXCERPT_LENGTH
            ? `${trimmed.slice(0, MAX_EXCERPT_LENGTH)}...`
            : trimmed;
    return `unexpected ${JSON.stringify(quoted)}`;
}

/** Walks the tree in document order and collects error and missing nodes. */
function collectFaults(root: SitterNode, content: string): SyntaxFaults {
    const faults: SyntaxFault[] = [];
    const pending: SitterNode[] = [root];

    while (pending.length > 0 && faults.length < MAX_REPORTED_FAULTS) {
        const node = pending.pop();
        if (node === undefined) {
            break;
        }
        if (node.isMissing()) {
            faults.push({
                position: toSourcePosition(node.startPosition().row, node.startPosition().column),
                detail: `missing ${JSON.stringify(node.kind())}`,
            });
            continue;
        }
        if (node.isError()) {
            faults.push({
                position: toSourcePosition(node.startPosition().row, node.startPosition().column),
                detail: excerpt(content, node),
            });
            continue;
        }
        for (let index = node.childCount() - 1; index >= 0; index -= 1) {
            const child = node.child(index);
            if (child !== null) {
                pending.push(child);
            }
        }
    }

    const [first, ...rest] = faults;
    if (first === undefined) {
        // `hasError()` was true, so a fault exists; this keeps the block honest anyway.
        return [{ position: toSourcePosition(0, 0), detail: "unparsable syntax" }];
    }
    return [first, ...rest];
}

/**
 * Builds the native parser port backed by `@xberg-io/tree-sitter-language-pack`.
 *
 * Only cached grammars are used: requesting a language that is not cached would
 * download a 23.7 MB bundle inside a tool call and stall the turn. Parsers are
 * reused per language because construction re-resolves the grammar.
 *
 * @returns A port whose methods never throw.
 * @throws Never.
 */
export function createNativeParserPort(): ParserPort {
    const parsers = new Map<string, Parser>();

    return {
        cachedLanguages: () => new Set(downloadedLanguages()),
        parse(language, content, timeoutMs) {
            try {
                if (!new Set(downloadedLanguages()).has(language)) {
                    return { kind: "failed", message: `grammar for ${language} is not cached` };
                }
                let parser = parsers.get(language);
                if (parser === undefined) {
                    parser = getParser(language);
                    parser.setParseTimeoutMs(timeoutMs);
                    parsers.set(language, parser);
                }
                const tree = parser.parse(content);
                if (tree === null) {
                    return { kind: "cancelled" };
                }
                const root = tree.rootNode();
                if (!root.hasError()) {
                    return { kind: "valid" };
                }
                return { kind: "invalid", faults: collectFaults(root, content) };
            } catch (error) {
                return {
                    kind: "failed",
                    message: error instanceof Error ? error.message : String(error),
                };
            }
        },
    };
}

/**
 * Decides whether candidate content parses.
 *
 * Order matters: size and cache checks come first so a call is never blocked by
 * work the guard refuses to do.
 *
 * @param candidate Content and the language that will parse it.
 * @param port Parser boundary, real in production, fake in tests.
 * @param limits From the guard configuration.
 * @returns `valid`, `invalid` with at least one fault, or `unchecked` with the reason.
 * @throws Never.
 */
export function checkSyntax(
    candidate: Candidate,
    port: ParserPort,
    limits: ParseLimits,
): SyntaxVerdict {
    if (Buffer.byteLength(candidate.content, "utf8") > limits.maxFileBytes) {
        return { kind: "unchecked", reason: "file-too-large" };
    }
    if (!port.cachedLanguages().has(candidate.language)) {
        return { kind: "unchecked", reason: "parser-not-cached" };
    }

    const outcome = port.parse(candidate.language, candidate.content, limits.parseTimeoutMs);
    switch (outcome.kind) {
        case "valid":
            return { kind: "valid" };
        case "invalid":
            return { kind: "invalid", faults: outcome.faults };
        case "cancelled":
            return { kind: "unchecked", reason: "parse-cancelled" };
        case "failed":
            return { kind: "unchecked", reason: "parser-failure" };
    }
}
