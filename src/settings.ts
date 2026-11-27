import type { AllowlistBuild } from "./languages.ts";
import {
    BUILTIN_LANGUAGES,
    type BuiltinLanguage,
    type GuardConfig,
    type GuardMode,
    type KnownLanguage,
    type LanguageAllowlist,
} from "./types.ts";

/** Languages warmed by default when the configuration names none. */
export const DEFAULT_WARM_LANGUAGES: readonly BuiltinLanguage[] = [
    "typescript",
    "tsx",
    "javascript",
    "python",
    "rust",
    "go",
    "json",
    "yaml",
    "toml",
    "bash",
    "css",
    "html",
];

/** Candidates above this size are not parsed; large files are rarely hand edits. */
export const DEFAULT_MAX_FILE_BYTES = 2_000_000;

/** A parse that exceeds this budget is abandoned and the call is allowed. */
export const DEFAULT_PARSE_TIMEOUT_MS = 2_000;

const MAX_FILE_BYTES_LIMIT = 50_000_000;
const MAX_PARSE_TIMEOUT_MS = 30_000;

/** Turns configured names into an allowlist; injected so settings stay pure. */
export type AllowlistBuilder = (names: readonly string[]) => AllowlistBuild;

/** Parsed settings plus every problem the user must see. */
export interface ParsedGuardMode {
    readonly mode: GuardMode;
    /** One message per problem; reported once per session. */
    readonly warnings: readonly string[];
}

const LANGUAGES_WARNING =
    "syntax-guard.languages must be a non-empty array of language names; using the built-in list";
const WARM_WARNING =
    "syntax-guard.warmLanguages must be an array of language names; using the default list";
const EXCLUDE_WARNING = "syntax-guard.exclude must be an array of glob patterns; ignoring it";
const SETTINGS_WARNING = "syntax-guard must be an object; using defaults";

function isStringArray(value: unknown): value is readonly string[] {
    return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function active(config: GuardConfig): GuardMode {
    return { kind: "active", config };
}

function positiveLimit(value: unknown, max: number): number | undefined {
    if (typeof value !== "number" || !Number.isInteger(value) || value <= 0 || value > max) {
        return undefined;
    }
    return value;
}

function defaultConfig(buildAllowlist: AllowlistBuilder): GuardConfig {
    return {
        languages: buildAllowlist([...BUILTIN_LANGUAGES]).allowlist,
        autoWarm: true,
        warmLanguages: buildAllowlist([...DEFAULT_WARM_LANGUAGES]).allowlist.names,
        exclude: [],
        maxFileBytes: DEFAULT_MAX_FILE_BYTES,
        parseTimeoutMs: DEFAULT_PARSE_TIMEOUT_MS,
    };
}

function readLanguages(
    value: unknown,
    buildAllowlist: AllowlistBuilder,
    warnings: string[],
): LanguageAllowlist | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (!isStringArray(value) || value.length === 0) {
        warnings.push(LANGUAGES_WARNING);
        return undefined;
    }

    const build = buildAllowlist(value);
    for (const name of build.rejected) {
        warnings.push(`unknown language ${JSON.stringify(name)} in syntax-guard.languages`);
    }
    if (build.allowlist.names.length === 0) {
        warnings.push("no configured language is known; using the built-in list");
        return undefined;
    }
    return build.allowlist;
}

function readWarmLanguages(
    value: unknown,
    fallback: readonly KnownLanguage[],
    languages: LanguageAllowlist,
    warnings: string[],
): readonly KnownLanguage[] {
    if (value === undefined) {
        return fallback;
    }
    if (!isStringArray(value)) {
        warnings.push(WARM_WARNING);
        return fallback;
    }

    const warm: KnownLanguage[] = [];
    for (const name of value) {
        if (languages.has(name)) {
            warm.push(name);
        } else {
            warnings.push(`warm language ${JSON.stringify(name)} is not in syntax-guard.languages`);
        }
    }
    return warm;
}

/**
 * Parses the `syntax-guard` settings value.
 *
 * Fields are validated one at a time: an invalid field falls back to its
 * default instead of discarding the whole object, because a typo in one field
 * must not silently disable the guard.
 *
 * @param rawValue Value stored under the `syntax-guard` key, or `undefined`.
 * @param buildAllowlist Boundary that validates language names against the pack.
 * @returns `disabled` only when `enabled` is exactly `false`.
 * @throws Never: malformed settings never break a session.
 */
export function loadGuardMode(
    rawValue: unknown,
    buildAllowlist: AllowlistBuilder,
): ParsedGuardMode {
    if (rawValue === undefined) {
        return { mode: active(defaultConfig(buildAllowlist)), warnings: [] };
    }
    if (typeof rawValue !== "object" || rawValue === null || Array.isArray(rawValue)) {
        return { mode: active(defaultConfig(buildAllowlist)), warnings: [SETTINGS_WARNING] };
    }

    const settings = rawValue as Record<string, unknown>;
    if (settings.enabled === false) {
        return { mode: { kind: "disabled" }, warnings: [] };
    }

    const warnings: string[] = [];
    const configured = readLanguages(settings.languages, buildAllowlist, warnings);
    const builtIn = configured === undefined;
    const languages = configured ?? buildAllowlist([...BUILTIN_LANGUAGES]).allowlist;

    let autoWarm = true;
    const autoWarmValue = settings.autoWarm;
    if (typeof autoWarmValue === "boolean") {
        autoWarm = autoWarmValue;
    } else if (autoWarmValue !== undefined) {
        warnings.push("syntax-guard.autoWarm must be a boolean; keeping it enabled");
    }

    const defaultWarm = builtIn
        ? buildAllowlist([...DEFAULT_WARM_LANGUAGES]).allowlist.names
        : languages.names;

    const excludeValue = settings.exclude;
    const exclude = isStringArray(excludeValue) ? excludeValue : [];
    if (excludeValue !== undefined && !isStringArray(excludeValue)) {
        warnings.push(EXCLUDE_WARNING);
    }

    const maxFileBytes = positiveLimit(settings.maxFileBytes, MAX_FILE_BYTES_LIMIT);
    if (settings.maxFileBytes !== undefined && maxFileBytes === undefined) {
        warnings.push("syntax-guard.maxFileBytes must be a positive integer; using the default");
    }

    const parseTimeoutMs = positiveLimit(settings.parseTimeoutMs, MAX_PARSE_TIMEOUT_MS);
    if (settings.parseTimeoutMs !== undefined && parseTimeoutMs === undefined) {
        warnings.push("syntax-guard.parseTimeoutMs must be a positive integer; using the default");
    }

    return {
        mode: active({
            languages,
            autoWarm,
            warmLanguages: readWarmLanguages(
                settings.warmLanguages,
                defaultWarm,
                languages,
                warnings,
            ),
            exclude,
            maxFileBytes: maxFileBytes ?? DEFAULT_MAX_FILE_BYTES,
            parseTimeoutMs: parseTimeoutMs ?? DEFAULT_PARSE_TIMEOUT_MS,
        }),
        warnings,
    };
}
