import { describe, expect, it } from "vitest";
import { createAllowlist, resolveLanguage, toKnownLanguage } from "../src/languages.ts";
import type { KnownLanguage } from "../src/types.ts";

const knownNames = new Set(["typescript", "json", "json5", "haskell"]);
const isKnown = (name: string): boolean => knownNames.has(name);

describe("createAllowlist", () => {
    it("keeps names the pack knows and reports the rest", () => {
        const { allowlist, rejected } = createAllowlist(
            ["typescript", "haskell", "no-such-language", "TypeScript"],
            isKnown,
        );

        expect(allowlist.names).toEqual(["typescript", "haskell"]);
        expect(rejected).toEqual(["no-such-language", "TypeScript"]);
    });

    it("accepts an empty list without rejecting anything", () => {
        const { allowlist, rejected } = createAllowlist([], isKnown);

        expect(allowlist.names).toEqual([]);
        expect(rejected).toEqual([]);
    });

    it("reports a name once when it repeats", () => {
        const { allowlist, rejected } = createAllowlist(
            ["typescript", "typescript", "nope"],
            isKnown,
        );

        expect(allowlist.names).toEqual(["typescript"]);
        expect(rejected).toEqual(["nope"]);
    });

    it("accepts only allowlisted names, not every name the pack knows", () => {
        const { allowlist } = createAllowlist(["typescript"], isKnown);

        expect(allowlist.has("typescript")).toBe(true);
        expect(allowlist.has("json")).toBe(false);
    });
});

describe("toKnownLanguage", () => {
    it("brands a name only when the pack knows it", () => {
        expect(toKnownLanguage("typescript", isKnown)).toBe("typescript");
        expect(toKnownLanguage("nope", isKnown)).toBeUndefined();
    });
});

describe("resolveLanguage", () => {
    const { allowlist } = createAllowlist(["typescript", "json"], isKnown);
    const detect = (path: string): string | null => {
        if (path.endsWith(".ts")) {
            return "typescript";
        }
        return path.endsWith(".json") ? "json" : null;
    };

    it("returns the detected language when the allowlist covers it", () => {
        const language: KnownLanguage | undefined = resolveLanguage("src/a.ts", allowlist, detect);

        expect(language).toBe("typescript");
    });

    it("returns undefined for a language outside the allowlist", () => {
        const wide = createAllowlist(["typescript"], isKnown).allowlist;

        expect(resolveLanguage("a.json", wide, detect)).toBeUndefined();
    });

    it("returns undefined when nothing is detected", () => {
        expect(resolveLanguage("README.md", allowlist, detect)).toBeUndefined();
    });

    it("returns undefined when detection throws", () => {
        const throwing = (): string | null => {
            throw new Error("native module vanished");
        };

        expect(resolveLanguage("a.ts", allowlist, throwing)).toBeUndefined();
    });
});
