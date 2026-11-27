import { describe, expect, it } from "vitest";
import { isExcluded } from "../src/exclude.ts";
import { formatBlockedCall } from "../src/messages.ts";
import { asAbsolutePath } from "../src/paths.ts";
import type { SyntaxFaults } from "../src/types.ts";

describe("formatBlockedCall", () => {
    const path = asAbsolutePath("/repo", "src/a.ts");

    it("names the file, the first position, and the fault", () => {
        const reason = formatBlockedCall(path, [
            { position: { line: 12, column: 5 }, detail: 'missing "}"' },
        ]);

        expect(reason).toContain("/repo/src/a.ts:12:5");
        expect(reason).toContain('missing "}"');
        expect(reason).toContain("unchanged");
    });

    it("caps the list and counts the rest", () => {
        const [first, ...rest] = Array.from({ length: 8 }, (_, index) => ({
            position: { line: index + 1, column: 1 },
            detail: `fault ${index + 1}`,
        }));
        if (first === undefined) {
            throw new Error("expected at least one fault");
        }
        const faults: SyntaxFaults = [first, ...rest];

        const reason = formatBlockedCall(path, faults);

        expect(reason).toContain("fault 5");
        expect(reason).not.toContain("fault 6");
        expect(reason).toContain("... and 3 more");
    });
});

describe("isExcluded", () => {
    it("matches cwd-relative minimatch patterns", () => {
        expect(isExcluded("docs/guide.md", ["docs/**"])).toBe(true);
        expect(isExcluded("src/a.generated.ts", ["**/*.generated.ts"])).toBe(true);
    });

    it("excludes nothing without patterns", () => {
        expect(isExcluded("docs/guide.md", [])).toBe(false);
    });

    it("treats a malformed pattern as non-matching", () => {
        expect(() => isExcluded("src/a.ts", [""])).not.toThrow();
        expect(isExcluded("src/a.ts", [""])).toBe(false);
    });
});
