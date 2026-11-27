import { describe, expect, it } from "vitest";
import { isExcluded } from "../src/exclude.ts";

describe("isExcluded", () => {
    it("matches cwd-relative minimatch patterns", () => {
        expect(isExcluded("docs/guide.md", ["docs/**"])).toBe(true);
        expect(isExcluded("src/a.generated.ts", ["**/*.generated.ts"])).toBe(true);
    });

    it("excludes nothing without patterns", () => {
        expect(isExcluded("docs/guide.md", [])).toBe(false);
    });

    it("does not match an unrelated path", () => {
        expect(isExcluded("src/a.ts", ["docs/**"])).toBe(false);
    });

    it("treats a malformed pattern as non-matching", () => {
        expect(() => isExcluded("src/a.ts", [""])).not.toThrow();
        expect(isExcluded("src/a.ts", [""])).toBe(false);
    });
});
