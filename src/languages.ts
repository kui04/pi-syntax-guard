import { detectLanguageFromPath, hasLanguage } from "@xberg-io/tree-sitter-language-pack";
import type { KnownLanguage, LanguageAllowlist } from "./types.ts";

/** Result of turning configured names into an allowlist. */
export interface AllowlistBuild {
    readonly allowlist: LanguageAllowlist;
    /** Names the pack registry does not know; they are never checked. */
    readonly rejected: readonly string[];
}

/** The only place a raw string becomes a `KnownLanguage`. */
function known(name: string): KnownLanguage {
    return name as KnownLanguage;
}

/**
 * Builds a session allowlist from configured names.
 *
 * A name counts only when the pack registry knows it, which is checked without
 * network access. Duplicates keep their first position and unknown names are
 * reported so configuration typos surface instead of silently narrowing the set.
 *
 * @param names Language names from settings, as written by the user.
 * @returns The allowlist plus the names that were dropped.
 * @throws Never.
 */
export function createAllowlist(names: readonly string[]): AllowlistBuild {
    const accepted: KnownLanguage[] = [];
    const rejected: string[] = [];
    const seen = new Set<string>();

    for (const name of names) {
        if (seen.has(name)) {
            continue;
        }
        seen.add(name);
        if (hasLanguage(name)) {
            accepted.push(known(name));
        } else {
            rejected.push(name);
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
 * @returns The guarded language, or `undefined` when the path stays unchecked.
 * @throws Never: detection failures are treated as "not allowed".
 */
export function resolveLanguage(
    rawPath: string,
    allowlist: LanguageAllowlist,
): KnownLanguage | undefined {
    const detected = detectLanguageFromPath(rawPath);
    if (detected === null) {
        return undefined;
    }
    return allowlist.has(detected) ? detected : undefined;
}
