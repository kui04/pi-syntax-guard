import { describe, expect, it } from "vitest";
import { decideToolCall } from "../src/guard.ts";
import { createAllowlist, loadPack, resolveLanguage, type PackFacade } from "../src/languages.ts";
import { asAbsolutePath } from "../src/paths.ts";
import { checkSyntax, createNativeParserPort, planFor } from "../src/parser.ts";
import { DEFAULT_WARM_LANGUAGES } from "../src/settings.ts";
import type { Candidate, KnownLanguage } from "../src/types.ts";
import { warmLanguages } from "../src/warm.ts";

/**
 * These tests use the real native parser. They skip unless a grammar is already
 * cached, so they never download inside a test run; CI warms grammars first.
 */
const pack: PackFacade | undefined = await loadPack().catch(() => undefined);
const cached = new Set(pack?.downloadedLanguages() ?? []);
const hasTypescript = pack !== undefined && cached.has("typescript");
const hasJson = pack !== undefined && cached.has("json") && cached.has("json5");

const limits = { maxFileBytes: 2_000_000, parseTimeoutMs: 2_000 };

function known(name: string): KnownLanguage {
    if (pack === undefined) {
        throw new Error("pack unavailable");
    }
    const [first] = createAllowlist([name], (candidate) => pack.hasLanguage(candidate)).allowlist
        .names;
    if (first === undefined) {
        throw new Error(`the pack does not know ${name}`);
    }
    return first;
}

function candidate(name: string, content: string): Candidate {
    if (pack === undefined) {
        throw new Error("pack unavailable");
    }
    return { path: asAbsolutePath("/repo", name), language: known("typescript"), content };
}

describe.skipIf(!hasTypescript)("native parser", () => {
    const port = pack === undefined ? undefined : createNativeParserPort(pack);

    it("accepts valid typescript", () => {
        if (port === undefined) {
            throw new Error("pack unavailable");
        }

        expect(checkSyntax(candidate("a.ts", "const a: number = 1;\n"), port, limits)).toEqual({
            kind: "valid",
        });
    });

    it("blocks a missing closing brace and reports its position", () => {
        if (port === undefined) {
            throw new Error("pack unavailable");
        }
        const content = "function f() {\n    return 1;\n";

        const verdict = checkSyntax(candidate("a.ts", content), port, limits);

        if (verdict.kind !== "invalid") {
            throw new Error(`expected invalid, got ${verdict.kind}`);
        }
        // tree-sitter pins a missing token to the end of the last parsed line.
        expect(verdict.report.faults[0].position.line).toBe(2);
        expect(verdict.report.faults[0].detail).toContain("missing");
    });

    it("quotes the offending text after multi-byte characters", () => {
        if (port === undefined) {
            throw new Error("pack unavailable");
        }
        const content = 'const label = "这是一段中文字符串，用来测试字节偏移";\nconst broken = ;\n';

        const verdict = checkSyntax(candidate("a.ts", content), port, limits);

        if (verdict.kind !== "invalid") {
            throw new Error(`expected invalid, got ${verdict.kind}`);
        }
        // Byte offsets must not leak into a UTF-16 slice, or the excerpt is lost.
        expect(verdict.report.faults[0].detail).toContain("=");
        expect(verdict.report.faults[0].detail).not.toBe("unexpected syntax");
    });

    it("collects every fault below the safety cap", () => {
        if (port === undefined) {
            throw new Error("pack unavailable");
        }
        const content = Array.from({ length: 25 }, (_, index) => `const v${index} = ;`).join("\n");

        const verdict = checkSyntax(candidate("a.ts", `${content}\n`), port, limits);

        if (verdict.kind !== "invalid") {
            throw new Error(`expected invalid, got ${verdict.kind}`);
        }
        expect(verdict.report.kind).toBe("complete");
        expect(verdict.report.faults).toHaveLength(25);
    });

    it("leaves a short list complete", () => {
        if (port === undefined) {
            throw new Error("pack unavailable");
        }

        const verdict = checkSyntax(candidate("a.ts", "const a = ;\n"), port, limits);

        if (verdict.kind !== "invalid") {
            throw new Error(`expected invalid, got ${verdict.kind}`);
        }
        expect(verdict.report.kind).toBe("complete");
    });

    it("marks a list that reached the safety cap as partial", () => {
        if (port === undefined) {
            throw new Error("pack unavailable");
        }
        const content = Array.from({ length: 600 }, (_, index) => `const w${index} = ;`).join("\n");

        const verdict = checkSyntax(candidate("a.ts", `${content}\n`), port, limits);

        if (verdict.kind !== "invalid") {
            throw new Error(`expected invalid, got ${verdict.kind}`);
        }
        expect(verdict.report.kind).toBe("partial");
        expect(verdict.report.faults).toHaveLength(500);
    });
});

describe.skipIf(!hasJson)("json and jsonc", () => {
    const port = pack === undefined ? undefined : createNativeParserPort(pack);
    const jsonLanguages =
        pack === undefined
            ? undefined
            : createAllowlist(["json"], (name) => pack.hasLanguage(name)).allowlist;

    function jsonCandidate(content: string): Candidate {
        if (pack === undefined || jsonLanguages === undefined) {
            throw new Error("pack unavailable");
        }
        const [language] = jsonLanguages.names;
        if (language === undefined) {
            throw new Error("json is not known");
        }
        return { path: asAbsolutePath("/repo", "tsconfig.json"), language, content };
    }

    it("accepts a tsconfig with comments and a trailing comma", () => {
        if (port === undefined) {
            throw new Error("pack unavailable");
        }
        const content = '{\n    // strict mode\n    "compilerOptions": { "strict": true },\n}\n';

        expect(checkSyntax(jsonCandidate(content), port, limits)).toEqual({ kind: "valid" });
    });

    it("still blocks a real json error", () => {
        if (port === undefined) {
            throw new Error("pack unavailable");
        }

        const verdict = checkSyntax(jsonCandidate('{"a": 1,, }'), port, limits);

        expect(verdict.kind).toBe("invalid");
    });
});

describe.skipIf(!hasJson)("json fallback plan", () => {
    it("plans json5 for json when the pack knows it", () => {
        if (pack === undefined) {
            throw new Error("pack unavailable");
        }

        expect(planFor(known("json"), (name) => pack.hasLanguage(name))).toEqual({
            primary: "json",
            fallback: "json5",
        });
    });
});

describe.skipIf(!hasTypescript)("native guard", () => {
    it("blocks a write of unparsable typescript end to end", async () => {
        if (pack === undefined) {
            throw new Error("pack unavailable");
        }
        const languages = createAllowlist(["typescript"], (name) =>
            pack.hasLanguage(name),
        ).allowlist;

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
                parser: createNativeParserPort(pack),
                detectLanguage: (path) => pack.detectLanguageFromPath(path),
                readFile: () => Promise.resolve(undefined),
                saveFaultList: () => Promise.resolve({ kind: "failed", error: "no temp dir" }),
                stageWrite: () => Promise.resolve(undefined),
            },
        );

        expect(decision.kind).toBe("block");
    });
});

describe("language resolution against the pack", () => {
    it.skipIf(pack === undefined)("resolves every default warm language", () => {
        if (pack === undefined) {
            throw new Error("pack unavailable");
        }
        const { allowlist } = createAllowlist([...DEFAULT_WARM_LANGUAGES], (name) =>
            pack.hasLanguage(name),
        );

        for (const name of DEFAULT_WARM_LANGUAGES) {
            expect(allowlist.has(name)).toBe(true);
        }
    });

    it.skipIf(pack === undefined)("maps a typescript file to typescript", () => {
        if (pack === undefined) {
            throw new Error("pack unavailable");
        }
        const { allowlist } = createAllowlist(["typescript"], (name) => pack.hasLanguage(name));

        expect(
            resolveLanguage("src/a.ts", allowlist, (path) => pack.detectLanguageFromPath(path)),
        ).toBe("typescript");
    });
});

describe.skipIf(!hasTypescript)("worker warm-up", () => {
    it("reports a warmed grammar without blocking the caller", async () => {
        const outcome = await warmLanguages([known("typescript")]);

        expect(outcome.kind).toBe("warmed");
    }, 60_000);
});
