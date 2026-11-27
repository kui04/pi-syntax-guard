import { downloadedLanguages } from "@xberg-io/tree-sitter-language-pack";
import { describe, expect, it } from "vitest";
import { decideToolCall } from "../src/guard.ts";
import { createAllowlist, resolveLanguage } from "../src/languages.ts";
import { asAbsolutePath } from "../src/paths.ts";
import { checkSyntax, createNativeParserPort } from "../src/parser.ts";
import { DEFAULT_WARM_LANGUAGES } from "../src/settings.ts";
import type { KnownLanguage } from "../src/types.ts";
import { warmLanguages } from "../src/warm.ts";

/**
 * These tests use the real native parser. They skip unless a grammar is already
 * cached, so they never download inside a test run; CI warms typescript first.
 */
const cached = new Set(downloadedLanguages());
const hasTypescript = cached.has("typescript");

const language: KnownLanguage | undefined = hasTypescript
    ? createAllowlist(["typescript"]).allowlist.names[0]
    : undefined;

const limits = { maxFileBytes: 2_000_000, parseTimeoutMs: 2_000 };

describe.skipIf(!hasTypescript)("native parser", () => {
    it("accepts valid typescript", () => {
        if (language === undefined) {
            throw new Error("expected a known language");
        }
        const port = createNativeParserPort();
        const candidate = {
            path: asAbsolutePath("/repo", "a.ts"),
            language,
            content: "const a: number = 1;\n",
        };

        expect(checkSyntax(candidate, port, limits)).toEqual({ kind: "valid" });
    });

    it("blocks a missing closing brace and reports its position", () => {
        if (language === undefined) {
            throw new Error("expected a known language");
        }
        const port = createNativeParserPort();
        const candidate = {
            path: asAbsolutePath("/repo", "a.ts"),
            language,
            content: "function f() {\n    return 1;\n",
        };

        const verdict = checkSyntax(candidate, port, limits);

        if (verdict.kind !== "invalid") {
            throw new Error(`expected invalid, got ${verdict.kind}`);
        }
        // tree-sitter pins a missing token to the end of the last parsed line.
        expect(verdict.faults[0].position.line).toBe(2);
        expect(verdict.faults[0].detail).toContain("missing");
    });

    it("blocks a statement the grammar cannot parse", () => {
        if (language === undefined) {
            throw new Error("expected a known language");
        }
        const port = createNativeParserPort();
        const candidate = {
            path: asAbsolutePath("/repo", "a.ts"),
            language,
            content: "const a = ;\n",
        };

        const verdict = checkSyntax(candidate, port, limits);

        if (verdict.kind !== "invalid") {
            throw new Error(`expected invalid, got ${verdict.kind}`);
        }
        expect(verdict.faults[0].position.line).toBe(1);
    });
});

describe.skipIf(!hasTypescript)("native guard", () => {
    it("blocks a write of unparsable typescript end to end", async () => {
        const languages = createAllowlist(["typescript"]).allowlist;

        const decision = await decideToolCall(
            {
                type: "tool_call",
                toolCallId: "call-1",
                toolName: "write",
                input: { path: "a.ts", content: "function f() {\n" },
            },
            {
                cwd: "/repo",
                mode: {
                    kind: "active",
                    config: {
                        languages,
                        autoWarm: false,
                        warmLanguages: [],
                        exclude: [],
                        maxFileBytes: 2_000_000,
                        parseTimeoutMs: 2_000,
                    },
                },
                parser: createNativeParserPort(),
                readFile: () => Promise.resolve(undefined),
            },
        );

        expect(decision.kind).toBe("block");
    });
});

describe("language resolution against the pack", () => {
    it("resolves every default warm language", () => {
        const { allowlist } = createAllowlist([...DEFAULT_WARM_LANGUAGES]);

        for (const name of DEFAULT_WARM_LANGUAGES) {
            expect(allowlist.has(name)).toBe(true);
        }
    });

    it("maps a typescript file to typescript", () => {
        const { allowlist } = createAllowlist(["typescript"]);

        expect(resolveLanguage("src/a.ts", allowlist)).toBe("typescript");
    });
});

describe.skipIf(!hasTypescript)("worker warm-up", () => {
    it("reports a warmed grammar without blocking the caller", async () => {
        if (language === undefined) {
            throw new Error("expected a known language");
        }

        const outcome = await warmLanguages([language]);

        expect(outcome.kind).toBe("warmed");
    }, 60_000);
});
