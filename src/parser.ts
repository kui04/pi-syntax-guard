import { Buffer } from "node:buffer";
import type { PackFacade, PackNode } from "./languages.ts";
import { toKnownLanguage } from "./languages.ts";
import type {
    Candidate,
    FaultReport,
    KnownLanguage,
    SyntaxFault,
    SyntaxFaults,
    SyntaxVerdict,
} from "./types.ts";

/** Safety cap only: a pathological file must not fill memory. Every fault below it reaches the model. */
const MAX_REPORTED_FAULTS = 500;

/** Longest error excerpt quoted back to the model. */
const MAX_EXCERPT_LENGTH = 60;

/**
 * Grammars tried for one language, in order. `json5` accepts the comments and
 * trailing commas that `tsconfig.json` and friends legitimately contain.
 */
export interface ParserPlan {
    readonly primary: KnownLanguage;
    readonly fallback?: KnownLanguage;
}

/** What one parse attempt produced. */
export type ParserOutcome =
    | { readonly kind: "valid" }
    | { readonly kind: "invalid"; readonly report: FaultReport }
    | { readonly kind: "cancelled" }
    | { readonly kind: "failed"; readonly message: string };

/** Per-call parse inputs. The cache set is passed in so the directory is read once. */
export interface ParseOptions {
    readonly timeoutMs: number;
    readonly cached: ReadonlySet<string>;
}

/**
 * The native parser, narrowed to what the guard needs. Tests replace this port
 * with a fake so the guard logic never depends on a downloaded grammar.
 */
export interface ParserPort {
    /** Languages whose grammar is present locally. Must not touch the network. */
    cachedLanguages(): ReadonlySet<string>;
    /** Parses content with a wall-clock budget. Never throws. */
    parse(language: KnownLanguage, content: string, options: ParseOptions): ParserOutcome;
}

/** Size and time limits taken from the guard configuration. */
export interface ParseLimits {
    readonly maxFileBytes: number;
    readonly parseTimeoutMs: number;
}

/**
 * Chooses the grammars for a language.
 *
 * @param language Allowlisted language of the file.
 * @param isKnown Pack registry check, so the fallback is only planned when present.
 * @returns The grammar order; a language without a fallback parses once.
 */
export function planFor(language: KnownLanguage, isKnown: (name: string) => boolean): ParserPlan {
    if (language === "json") {
        const json5 = toKnownLanguage("json5", isKnown);
        if (json5 !== undefined) {
            return { primary: language, fallback: json5 };
        }
    }
    return { primary: language };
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

/** Byte offsets are the only ones tree-sitter reports, so slice the UTF-8 bytes. */
function excerpt(contentBytes: Buffer, node: PackNode): string {
    const text = contentBytes
        .subarray(node.startByte(), node.endByte())
        .toString("utf8")
        .split("\n")[0];
    const trimmed = (text ?? "").trim();
    if (trimmed.length === 0) {
        return "unexpected syntax";
    }
    const quoted =
        trimmed.length > MAX_EXCERPT_LENGTH
            ? `${trimmed.slice(0, MAX_EXCERPT_LENGTH)}...`
            : trimmed;
    return `unexpected ${JSON.stringify(quoted)}`;
}

/** Narrows the collected list; `hasError()` proved a fault exists. */
function toFaults(faults: SyntaxFault[]): SyntaxFaults {
    const [first, ...rest] = faults;
    if (first === undefined) {
        // `hasError()` was true, so a fault exists; this keeps the block honest anyway.
        return [{ position: toSourcePosition(0, 0), detail: "unparsable syntax" }];
    }
    return [first, ...rest];
}

/** Describes one error or missing node, or `undefined` for a node that parses. */
function faultOf(node: PackNode, contentBytes: Buffer): SyntaxFault | undefined {
    if (node.isMissing()) {
        return {
            position: toSourcePosition(node.startPosition().row, node.startPosition().column),
            detail: `missing ${JSON.stringify(node.kind())}`,
        };
    }
    if (node.isError()) {
        return {
            position: toSourcePosition(node.startPosition().row, node.startPosition().column),
            detail: excerpt(contentBytes, node),
        };
    }
    return undefined;
}

/**
 * Walks the tree in document order and collects error and missing nodes.
 *
 * The walk continues one node past the cap: meeting another fault there proves
 * the list is partial, so the model is told more faults exist instead of being
 * told the file is clean after the listed ones.
 */
function collectFaults(root: PackNode, content: string): FaultReport {
    const contentBytes = Buffer.from(content, "utf8");
    const faults: SyntaxFault[] = [];
    const pending: PackNode[] = [root];

    while (pending.length > 0) {
        const node = pending.pop();
        if (node === undefined) {
            break;
        }
        const fault = faultOf(node, contentBytes);
        if (fault !== undefined) {
            if (faults.length >= MAX_REPORTED_FAULTS) {
                return { kind: "partial", faults: toFaults(faults) };
            }
            faults.push(fault);
            continue;
        }
        for (let index = node.childCount() - 1; index >= 0; index -= 1) {
            const child = node.child(index);
            if (child !== null) {
                pending.push(child);
            }
        }
    }

    return { kind: "complete", faults: toFaults(faults) };
}

/**
 * Builds the native parser port.
 *
 * Only cached grammars are used: requesting a language that is not cached would
 * download a 23.7 MB bundle inside a tool call and stall the turn. Parsers are
 * reused per grammar because construction re-resolves the grammar.
 *
 * @param pack Lazy-loaded facade; a missing grammar surfaces as a failed outcome.
 * @returns A port whose methods never throw.
 * @throws Never.
 */
export function createNativeParserPort(pack: PackFacade): ParserPort {
    const parsers = new Map<string, ReturnType<PackFacade["getParser"]>>();

    const verdict = (
        grammar: KnownLanguage,
        content: string,
        options: ParseOptions,
    ): ParserOutcome => {
        let parser = parsers.get(grammar);
        if (parser === undefined) {
            parser = pack.getParser(grammar);
            parser.setParseTimeoutMs(options.timeoutMs);
            parsers.set(grammar, parser);
        }
        const tree = parser.parse(content);
        if (tree === null) {
            return { kind: "cancelled" };
        }
        const root = tree.rootNode();
        if (!root.hasError()) {
            return { kind: "valid" };
        }
        return { kind: "invalid", report: collectFaults(root, content) };
    };

    return {
        cachedLanguages: () => new Set(pack.downloadedLanguages()),
        parse(language, content, options) {
            try {
                if (!options.cached.has(language)) {
                    return { kind: "failed", message: `grammar for ${language} is not cached` };
                }
                const plan = planFor(language, (name) => pack.hasLanguage(name));
                const primary = verdict(plan.primary, content, options);
                if (primary.kind !== "invalid" || plan.fallback === undefined) {
                    return primary;
                }
                if (!options.cached.has(plan.fallback)) {
                    return primary;
                }
                // The fallback only relaxes the verdict; a real error still fails both.
                return verdict(plan.fallback, content, options).kind === "valid"
                    ? { kind: "valid" }
                    : primary;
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
    const cached = port.cachedLanguages();
    if (!cached.has(candidate.language)) {
        return { kind: "unchecked", reason: "parser-not-cached" };
    }

    const outcome = port.parse(candidate.language, candidate.content, {
        timeoutMs: limits.parseTimeoutMs,
        cached,
    });
    switch (outcome.kind) {
        case "valid":
            return { kind: "valid" };
        case "invalid":
            return { kind: "invalid", report: outcome.report };
        case "cancelled":
            return { kind: "unchecked", reason: "parse-cancelled" };
        case "failed":
            return { kind: "unchecked", reason: "parser-failure" };
    }
}
