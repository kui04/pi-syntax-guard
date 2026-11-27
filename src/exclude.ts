import { sep } from "node:path";
import { minimatch } from "minimatch";

/**
 * Reports whether a path is excluded by configuration.
 *
 * Patterns use minimatch syntax and are matched against the path relative to
 * the session cwd, so `docs/**` behaves the same in every checkout.
 *
 * @param relativePath Path relative to the session cwd.
 * @param patterns Configured patterns; an empty list excludes nothing.
 * @returns `true` when any pattern matches.
 * @throws Never: a malformed pattern counts as non-matching.
 */
export function isExcluded(relativePath: string, patterns: readonly string[]): boolean {
    const normalized = relativePath.split(sep).join("/");
    return patterns.some((pattern) => {
        try {
            return minimatch(normalized, pattern, { dot: true });
        } catch {
            return false;
        }
    });
}
