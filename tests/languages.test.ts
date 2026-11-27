import { describe, expect, it } from "vitest";
import { createAllowlist, resolveLanguage } from "../src/languages.ts";

describe("createAllowlist", () => {
    it("keeps names the pack knows and reports the rest", () => {
        const { allowlist, rejected } = createAllowlist([
            "typescript",
            "haskell",
            "no-such-language",
            "TypeScript",
        ]);

        expect(allowlist.names).toEqual(["typescript", "haskell"]);
        expect(rejected).toEqual(["no-such-language", "TypeScript"]);
    });

    it("accepts an empty list without rejecting anything", () => {
        const { allowlist, rejected } = createAllowlist([]);

        expect(allowlist.names).toEqual([]);
        expect(rejected).toEqual([]);
    });

    it("reports a name once when it repeats", () => {
        const { allowlist, rejected } = createAllowlist(["typescript", "typescript", "nope"]);

        expect(allowlist.names).toEqual(["typescript"]);
        expect(rejected).toEqual(["nope"]);
    });

    it("accepts only allowlisted names, not every name the pack knows", () => {
        const { allowlist } = createAllowlist(["typescript"]);

        expect(allowlist.has("typescript")).toBe(true);
        expect(allowlist.has("python")).toBe(false);
    });
});

describe("resolveLanguage", () => {
    const { allowlist } = createAllowlist(["typescript", "tsx", "javascript", "json"]);

    it("maps one language to several extensions", () => {
        expect(resolveLanguage("src/a.ts", allowlist)).toBe("typescript");
        expect(resolveLanguage("src/a.tsx", allowlist)).toBe("tsx");
        expect(resolveLanguage("src/a.mjs", allowlist)).toBe("javascript");
        expect(resolveLanguage("src/a.js", allowlist)).toBe("javascript");
    });

    it("returns undefined for a language outside the allowlist", () => {
        expect(resolveLanguage("README.md", allowlist)).toBeUndefined();
        expect(resolveLanguage("src/a.py", allowlist)).toBeUndefined();
    });

    it("returns undefined for an extension no grammar claims", () => {
        expect(resolveLanguage("pnpm-lock.lock", allowlist)).toBeUndefined();
        expect(resolveLanguage("Makefile", allowlist)).toBeUndefined();
    });
});
