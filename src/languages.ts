import type { KnownLanguage, LanguageAllowlist } from "./types.ts";

/**
 * The slice of `@xberg-io/tree-sitter-language-pack` the extension uses.
 *
 * Loaded lazily: the package ships native bindings for linux, macOS, and
 * Windows only, so a static import would fail to load the whole extension on
 * any other platform. A failed load degrades the guard instead.
 */
export interface PackFacade {
    detectLanguageFromPath(path: string): string | null;
    hasLanguage(name: string): boolean;
    downloadedLanguages(): string[];
    getParser(name: string): PackParser;
}

/** Structural view of the pack's parser, so this module needs no native types. */
export interface PackParser {
    setParseTimeoutMs(timeoutMs: number): void;
    parse(source: string): PackTree | null;
}

/** Structural view of the pack's tree. */
export interface PackTree {
    rootNode(): PackNode;
}

/** Structural view of the pack's node. */
export interface PackNode {
    kind(): string;
    startByte(): number;
    endByte(): number;
    startPosition(): { readonly row: number; readonly column: number };
    isMissing(): boolean;
    isError(): boolean;
    hasError(): boolean;
    childCount(): number;
    child(index: number): PackNode | null;
}

/**
 * Imports the language pack on first use.
 *
 * @returns The facade; callers treat a rejection as "guard unavailable".
 * @throws When the platform has no native binding.
 */
export async function loadPack(): Promise<PackFacade> {
    const pack = await import("@xberg-io/tree-sitter-language-pack");
    return {
        detectLanguageFromPath: (path) => pack.detectLanguageFromPath(path),
        hasLanguage: (name) => pack.hasLanguage(name),
        downloadedLanguages: () => pack.downloadedLanguages(),
        getParser: (name) => pack.getParser(name),
    };
}

/** The only place a raw string becomes a `KnownLanguage`, after a pack check. */
export function toKnownLanguage(
    name: string,
    isKnown: (name: string) => boolean,
): KnownLanguage | undefined {
    return isKnown(name) ? (name as KnownLanguage) : undefined;
}

/** Result of turning configured names into an allowlist. */
export interface AllowlistBuild {
    readonly allowlist: LanguageAllowlist;
    /** Names the pack registry does not know; they are never checked. */
    readonly rejected: readonly string[];
}

/**
 * Builds a session allowlist from configured names.
 *
 * A name counts only when the pack registry knows it, which is checked without
 * network access. Duplicates keep their first position and unknown names are
 * reported so configuration typos surface instead of silently narrowing the set.
 *
 * @param names Language names from settings, as written by the user.
 * @param isKnown Pack registry check, injected so tests need no native module.
 * @returns The allowlist plus the names that were dropped.
 * @throws Never.
 */
export function createAllowlist(
    names: readonly string[],
    isKnown: (name: string) => boolean,
): AllowlistBuild {
    const accepted: KnownLanguage[] = [];
    const rejected: string[] = [];
    const seen = new Set<string>();

    for (const name of names) {
        if (seen.has(name)) {
            continue;
        }
        seen.add(name);
        const known = toKnownLanguage(name, isKnown);
        if (known === undefined) {
            rejected.push(name);
        } else {
            accepted.push(known);
        }
    }

    const allowed = new Set<string>(accepted);
    return {
        allowlist: {
            names: accepted,
            has: (name: string): name is KnownLanguage => allowed.has(name),
        },
        rejected,
    };
}

/**
 * Detects the language of a path and keeps it only when the allowlist covers it.
 *
 * @param rawPath Path as the model sent it; only the extension is used.
 * @param allowlist Effective allowlist for this session.
 * @param detect Pack detector, injected so tests need no native module.
 * @returns The guarded language, or `undefined` when the path stays unchecked.
 * @throws Never: detection failures are treated as "not allowed".
 */
export function resolveLanguage(
    rawPath: string,
    allowlist: LanguageAllowlist,
    detect: (path: string) => string | null,
): KnownLanguage | undefined {
    let detected: string | null;
    try {
        detected = detect(rawPath);
    } catch {
        return undefined;
    }
    if (detected === null) {
        return undefined;
    }
    return allowlist.has(detected) ? detected : undefined;
}
