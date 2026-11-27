import { describe, expect, it } from "vitest";
import {
    DEFAULT_MAX_FILE_BYTES,
    DEFAULT_PARSE_TIMEOUT_MS,
    DEFAULT_WARM_LANGUAGES,
    loadGuardMode,
} from "../src/settings.ts";
import { BUILTIN_LANGUAGES, type KnownLanguage, type LanguageAllowlist } from "../src/types.ts";

const knownNames = new Set<string>([...BUILTIN_LANGUAGES, "haskell"]);

/** Mirrors the real builder: keep known names, report the rest, preserve order. */
function buildAllowlist(names: readonly string[]): {
    allowlist: LanguageAllowlist;
    rejected: readonly string[];
} {
    const accepted = names.filter((name) => knownNames.has(name));
    return {
        allowlist: fakeAllowlist(accepted),
        rejected: names.filter((n) => !knownNames.has(n)),
    };
}

function fakeAllowlist(names: readonly string[]): LanguageAllowlist {
    const accepted = new Set(names);
    return {
        names: names as readonly KnownLanguage[],
        has: (name: string): name is KnownLanguage => accepted.has(name),
    };
}

describe("loadGuardMode", () => {
    it("uses the built-in languages and defaults when the key is absent", () => {
        const { mode, warnings } = loadGuardMode(undefined, buildAllowlist);

        expect(warnings).toEqual([]);
        expect(mode.kind).toBe("active");
        if (mode.kind !== "active") {
            throw new Error("expected an active mode");
        }
        expect(mode.config.languages.names).toEqual([...BUILTIN_LANGUAGES]);
        expect(mode.config.autoWarm).toBe(true);
        expect(mode.config.warmLanguages).toEqual([...DEFAULT_WARM_LANGUAGES]);
        expect(mode.config.exclude).toEqual([]);
        expect(mode.config.maxFileBytes).toBe(DEFAULT_MAX_FILE_BYTES);
        expect(mode.config.parseTimeoutMs).toBe(DEFAULT_PARSE_TIMEOUT_MS);
    });

    it("is disabled only when enabled is exactly false", () => {
        expect(loadGuardMode({ enabled: false }, buildAllowlist).mode).toEqual({
            kind: "disabled",
        });
        expect(loadGuardMode({ enabled: "false" }, buildAllowlist).mode.kind).toBe("active");
    });

    it("replaces the built-in list and warms the configured list", () => {
        const { mode, warnings } = loadGuardMode(
            { languages: ["typescript", "haskell", "nope"] },
            buildAllowlist,
        );

        expect(warnings).toEqual(['unknown language "nope" in syntax-guard.languages']);
        if (mode.kind !== "active") {
            throw new Error("expected an active mode");
        }
        expect(mode.config.languages.names).toEqual(["typescript", "haskell"]);
        expect(mode.config.warmLanguages).toEqual(["typescript", "haskell"]);
    });

    it("falls back to built-ins when languages is unusable", () => {
        const empty = loadGuardMode({ languages: [] }, buildAllowlist);
        const wrongType = loadGuardMode({ languages: "typescript" }, buildAllowlist);

        expect(empty.mode.kind).toBe("active");
        if (empty.mode.kind !== "active") {
            throw new Error("expected an active mode");
        }
        expect(empty.mode.config.languages.names).toEqual([...BUILTIN_LANGUAGES]);
        expect(empty.warnings).toEqual([
            "syntax-guard.languages must be a non-empty array of language names; using the built-in list",
        ]);
        expect(wrongType.warnings).toHaveLength(1);
    });

    it("keeps a valid exclude list and rejects a malformed one", () => {
        const valid = loadGuardMode({ exclude: ["docs/**"] }, buildAllowlist);
        const invalid = loadGuardMode({ exclude: "docs/**" }, buildAllowlist);

        if (valid.mode.kind !== "active" || invalid.mode.kind !== "active") {
            throw new Error("expected an active mode");
        }
        expect(valid.mode.config.exclude).toEqual(["docs/**"]);
        expect(valid.warnings).toEqual([]);
        expect(invalid.mode.config.exclude).toEqual([]);
        expect(invalid.warnings).toEqual([
            "syntax-guard.exclude must be an array of glob patterns; ignoring it",
        ]);
    });

    it("rejects non-positive and non-integer limits", () => {
        for (const maxFileBytes of [0, -1, 1.5, "big", null]) {
            const { mode, warnings } = loadGuardMode({ maxFileBytes }, buildAllowlist);

            if (mode.kind !== "active") {
                throw new Error("expected an active mode");
            }
            expect(mode.config.maxFileBytes).toBe(DEFAULT_MAX_FILE_BYTES);
            expect(warnings).toHaveLength(1);
        }
    });

    it("drops warm languages the allowlist does not contain", () => {
        const { mode, warnings } = loadGuardMode(
            { languages: ["typescript"], warmLanguages: ["typescript", "json"] },
            buildAllowlist,
        );

        if (mode.kind !== "active") {
            throw new Error("expected an active mode");
        }
        expect(mode.config.warmLanguages).toEqual(["typescript"]);
        expect(warnings).toEqual(['warm language "json" is not in syntax-guard.languages']);
    });

    it("treats an explicit empty warm list as opting out", () => {
        const { mode, warnings } = loadGuardMode({ warmLanguages: [] }, buildAllowlist);

        if (mode.kind !== "active") {
            throw new Error("expected an active mode");
        }
        expect(mode.config.warmLanguages).toEqual([]);
        expect(warnings).toEqual([]);
    });

    it("reports a malformed settings value instead of throwing", () => {
        for (const rawValue of ["on", 42, [], null]) {
            const { mode, warnings } = loadGuardMode(rawValue, buildAllowlist);

            expect(mode.kind).toBe("active");
            expect(warnings).toHaveLength(1);
        }
    });
});
