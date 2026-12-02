import { describe, expect, it } from "vitest";
import { createAllowlist } from "../src/languages.ts";
import { asAbsolutePath } from "../src/paths.ts";
import {
    checkSyntax,
    planFor,
    toSourcePosition,
    type ParserOutcome,
    type ParserPort,
} from "../src/parser.ts";
import type { Candidate, KnownLanguage } from "../src/types.ts";

const language: KnownLanguage =
    createAllowlist(["typescript"], () => true).allowlist.names[0] ?? fail();
const jsonLanguage: KnownLanguage =
    createAllowlist(["json"], () => true).allowlist.names[0] ?? fail();

function fail(): never {
    throw new Error("the pack does not know typescript");
}

const limits = { maxFileBytes: 100, parseTimeoutMs: 2_000 };

function candidate(content: string): Candidate {
    return { path: asAbsolutePath("/repo", "a.ts"), language, content };
}

/** Fake port: an uncached grammar must never be parsed, so failing loudly here is the assertion. */
function fakePort(cached: readonly string[], outcome: ParserOutcome): ParserPort {
    const available = new Set(cached);
    return {
        cachedLanguages: () => available,
        parse: () => outcome,
    };
}

describe("checkSyntax", () => {
    it("reports valid content", () => {
        expect(
            checkSyntax(
                candidate("const a = 1;"),
                fakePort(["typescript"], { kind: "valid" }),
                limits,
            ),
        ).toEqual({
            kind: "valid",
        });
    });

    it("skips an uncached grammar without parsing", () => {
        const port = fakePort([], { kind: "valid" });

        expect(checkSyntax(candidate("const a = 1;"), port, limits)).toEqual({
            kind: "unchecked",
            reason: "parser-not-cached",
        });
    });

    it("skips content above the size limit before checking the cache", () => {
        const oversized = "é".repeat(60);

        expect(checkSyntax(candidate(oversized), fakePort([], { kind: "valid" }), limits)).toEqual({
            kind: "unchecked",
            reason: "file-too-large",
        });
    });

    it("passes faults through", () => {
        const report = {
            kind: "complete",
            faults: [{ position: { line: 2, column: 1 }, detail: 'unexpected "}"' }],
        } as const;

        expect(
            checkSyntax(
                candidate("}"),
                fakePort(["typescript"], { kind: "invalid", report }),
                limits,
            ),
        ).toEqual({
            kind: "invalid",
            report,
        });
    });

    it("reports a cancelled parse as unchecked", () => {
        expect(
            checkSyntax(candidate("}"), fakePort(["typescript"], { kind: "cancelled" }), limits),
        ).toEqual({
            kind: "unchecked",
            reason: "parse-cancelled",
        });
    });

    it("reports a parser failure as unchecked", () => {
        expect(
            checkSyntax(
                candidate("}"),
                fakePort(["typescript"], { kind: "failed", message: "boom" }),
                limits,
            ),
        ).toEqual({ kind: "unchecked", reason: "parser-failure" });
    });
});

describe("planFor", () => {
    const isJson5Known = (name: string): boolean => name === "json5";

    it("retries json content with json5", () => {
        expect(planFor(jsonLanguage, isJson5Known)).toEqual({
            primary: jsonLanguage,
            fallback: "json5",
        });
    });

    it("does not plan a fallback the pack cannot load", () => {
        expect(planFor(jsonLanguage, () => false)).toEqual({ primary: jsonLanguage });
    });

    it("plans a single grammar for other languages", () => {
        expect(planFor(language, isJson5Known)).toEqual({ primary: language });
    });
});

describe("toSourcePosition", () => {
    it("converts tree-sitter coordinates to 1-based positions", () => {
        expect(toSourcePosition(0, 0)).toEqual({ line: 1, column: 1 });
        expect(toSourcePosition(11, 4)).toEqual({ line: 12, column: 5 });
    });
});
