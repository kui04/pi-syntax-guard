/**
 * Domain types for the syntax guard. Every value that reaches the core is a
 * proof that a boundary check already ran: paths are resolved, languages come
 * from the allowlist, edit payloads are parsed, and positions are 1-based.
 */

/**
 * Languages checked when the user configures none. The effective allowlist is
 * `GuardConfig.languages`; this list only supplies the default.
 *
 * `sql` is deliberately absent: no single grammar accepts PostgreSQL dollar
 * quoting, T-SQL `TOP`, and MySQL syntax together, so checking `.sql` files
 * would block valid writes. Add `sql` through `syntax-guard.languages` to opt in.
 * Keep names in sync with `detectLanguageFromPath` from the language pack.
 */
export const BUILTIN_LANGUAGES = [
    "typescript",
    "tsx",
    "javascript",
    "python",
    "rust",
    "go",
    "java",
    "c",
    "cpp",
    "csharp",
    "ruby",
    "php",
    "bash",
    "lua",
    "swift",
    "kotlin",
    "json",
    "yaml",
    "toml",
    "css",
    "html",
    "vue",
    "svelte",
    "nix",
] as const;

/** A language from {@link BUILTIN_LANGUAGES}. */
export type BuiltinLanguage = (typeof BUILTIN_LANGUAGES)[number];

declare const knownLanguageBrand: unique symbol;

/**
 * A language name the pack registry knows. Only `createAllowlist` and
 * `LanguageAllowlist.has` produce one, so an unchecked settings string cannot
 * reach the parser.
 */
export type KnownLanguage = string & { readonly [knownLanguageBrand]: "known" };

/** The languages one session checks. Built only by the settings boundary. */
export interface LanguageAllowlist {
    /** Configured names the pack knows, in the order the user gave them. */
    readonly names: readonly KnownLanguage[];
    /** Membership test; a `true` result proves the pack knows the name too. */
    has(name: string): name is KnownLanguage;
}

declare const absolutePathBrand: unique symbol;

/** A path resolved against the session cwd. Only `asAbsolutePath` produces one. */
export type AbsolutePath = string & { readonly [absolutePathBrand]: "absolute" };

declare const blockReasonBrand: unique symbol;

/** Model-facing text explaining why a call was blocked. Only `formatBlockedCall` produces one. */
export type BlockReason = string & { readonly [blockReasonBrand]: "blocked" };

/** A 1-based source position, so the model can jump to it directly. */
export interface SourcePosition {
    readonly line: number;
    readonly column: number;
}

/** One error or missing node that tree-sitter reported. */
export interface SyntaxFault {
    readonly position: SourcePosition;
    /** What is wrong or missing, in words the model can act on. */
    readonly detail: string;
}

/**
 * Why a call passed without being parsed. Each value is a distinct, reportable
 * outcome, so callers never guess from a boolean.
 */
export type UncheckedReason =
    | "language-not-allowed"
    | "parser-not-cached"
    | "file-unreadable"
    | "file-too-large"
    | "edits-unpredictable"
    | "parse-cancelled"
    | "parser-failure"
    | "internal-error";

/** File content together with the language that will parse it. */
export interface Candidate {
    readonly path: AbsolutePath;
    readonly language: KnownLanguage;
    readonly content: string;
}

/** Result of predicting the content an `edit` call writes. */
export type Prediction =
    | { readonly kind: "predicted"; readonly content: string }
    | { readonly kind: "unpredictable"; readonly reason: UncheckedReason };

/** One or more faults; a block always carries a reason. */
export type SyntaxFaults = readonly [SyntaxFault, ...SyntaxFault[]];

declare const relativePathBrand: unique symbol;

/** A path already shortened against the session cwd; only `toRelativePath` produces one. */
export type RelativePath = string & { readonly [relativePathBrand]: "relative" };

/**
 * Faults from one parse. `partial` means the parser stopped before the end of
 * the file, so more faults exist than the ones reported.
 */
export type FaultReport =
    | { readonly kind: "complete"; readonly faults: SyntaxFaults }
    | { readonly kind: "partial"; readonly faults: SyntaxFaults };

/**
 * The single display model behind a guard block: the file the call would have
 * written, its faults, and whether the parser saw all of them. The model-facing
 * text and the TUI component both render this value, so they cannot disagree.
 */
export interface FaultSummary {
    readonly path: RelativePath;
    /** `partial` means more faults exist than the parser collected. */
    readonly completeness: "complete" | "partial";
    readonly faults: SyntaxFaults;
}

/** The full fault list was saved, or why it could not be. */
export type FaultListSave =
    | { readonly kind: "saved"; readonly path: string }
    | { readonly kind: "failed"; readonly error: string };

/** Where the fault list went: inline, or the result of saving the overflow. */
export type FaultSpill = FaultListSave | { readonly kind: "inline" };

/**
 * Content of a blocked `write`, saved so the model repairs it in place instead
 * of re-sending the whole file.
 */
export interface StagedWrite {
    readonly path: string;
}

/** Tool whose call the guard is judging; only `write` sends a whole file. */
export type ToolKind = "write" | "edit";

/** Result of parsing candidate content. */
export type SyntaxVerdict =
    | { readonly kind: "valid" }
    | { readonly kind: "invalid"; readonly report: FaultReport }
    | { readonly kind: "unchecked"; readonly reason: UncheckedReason };

/** What the guard decided for one tool call. */
export type GuardDecision =
    | { readonly kind: "allow"; readonly checked: true }
    | { readonly kind: "allow"; readonly checked: false }
    | { readonly kind: "allow-unchecked"; readonly reason: UncheckedReason }
    | { readonly kind: "block"; readonly reason: BlockReason; readonly view: FaultSummary };

/** A single exact-text replacement, already parsed from the tool input. */
export interface TextEdit {
    readonly oldText: string;
    readonly newText: string;
}

/** Validated guard configuration. */
export interface GuardConfig {
    /** Effective allowlist; configured names replace the built-in default. */
    readonly languages: LanguageAllowlist;
    /** Warm project languages in the background when a session starts. */
    readonly autoWarm: boolean;
    /** Languages to warm; always a subset of the allowlist. */
    readonly warmLanguages: readonly KnownLanguage[];
    /** Additional minimatch patterns, relative to cwd, that stay unchecked. */
    readonly exclude: readonly string[];
    /** Candidate content above this size is not parsed. */
    readonly maxFileBytes: number;
    /** Wall-clock budget for one parse before it is abandoned. */
    readonly parseTimeoutMs: number;
}

/** Whether the guard runs in this session. */
export type GuardMode =
    { readonly kind: "active"; readonly config: GuardConfig } | { readonly kind: "disabled" };
