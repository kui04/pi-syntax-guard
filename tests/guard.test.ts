import type { EditToolCallEvent, WriteToolCallEvent } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { decideToolCall, type GuardDeps } from "../src/guard.ts";
import { createAllowlist } from "../src/languages.ts";
import type { ParserOutcome, ParserPort } from "../src/parser.ts";
import type { AbsolutePath, GuardMode } from "../src/types.ts";

const languages = createAllowlist(["typescript", "javascript"], () => true).allowlist;

function activeMode(
    overrides: { exclude?: readonly string[]; maxFileBytes?: number } = {},
): GuardMode {
    return {
        kind: "active",
        config: {
            languages,
            autoWarm: false,
            warmLanguages: [],
            exclude: overrides.exclude ?? [],
            maxFileBytes: overrides.maxFileBytes ?? 1_000,
            parseTimeoutMs: 1_000,
        },
    };
}

interface FakePort extends ParserPort {
    readonly calls: { language: string; content: string }[];
}

function fakePort(outcome: ParserOutcome, cached = ["typescript", "javascript"]): FakePort {
    const calls: { language: string; content: string }[] = [];
    return {
        calls,
        cachedLanguages: () => new Set(cached),
        parse: (language, content) => {
            calls.push({ language, content });
            return outcome;
        },
    };
}

function deps(
    port: ParserPort,
    readFile: (path: AbsolutePath) => Promise<string | undefined> = () =>
        Promise.resolve(undefined),
    mode: GuardMode = activeMode(),
): GuardDeps {
    return {
        cwd: "/repo",
        mode,
        parser: port,
        readFile,
        saveFaultList: (content: string) =>
            Promise.resolve({ kind: "saved", path: `/tmp/pi-syntax-guard-${content.length}.txt` }),
        stageWrite: (target: string, content: string) =>
            Promise.resolve({
                path: `/tmp/pi-syntax-guard-stage/${target.split("/").at(-1) ?? "x"}`,
                content,
            }),
        detectLanguage: (path: string) =>
            path.endsWith(".ts") ? "typescript" : path.endsWith(".md") ? "markdown" : null,
    };
}

function writeEvent(path: string, content: string): WriteToolCallEvent {
    return { type: "tool_call", toolCallId: "call-1", toolName: "write", input: { path, content } };
}

function editEvent(path: string, edits: EditToolCallEvent["input"]["edits"]): EditToolCallEvent {
    return { type: "tool_call", toolCallId: "call-2", toolName: "edit", input: { path, edits } };
}

const invalid: ParserOutcome = {
    kind: "invalid",
    report: {
        kind: "complete",
        faults: [{ position: { line: 1, column: 1 }, detail: 'missing "}"' }],
    },
};

describe("decideToolCall", () => {
    it("blocks a write whose content does not parse", async () => {
        const port = fakePort(invalid);

        const decision = await decideToolCall(writeEvent("src/a.ts", "}"), deps(port));

        expect(decision.kind).toBe("block");
        if (decision.kind !== "block") {
            throw new Error("expected a block");
        }
        expect(decision.reason).toContain("src/a.ts:1:1");
        expect(decision.reason).toContain('missing "}"');
        expect(decision.reason).not.toContain("/repo/");
        expect(decision.view.path).toBe("src/a.ts");
        expect(port.calls).toHaveLength(1);
    });

    it("allows a write that parses", async () => {
        const decision = await decideToolCall(
            writeEvent("src/a.ts", "const a = 1;"),
            deps(fakePort({ kind: "valid" })),
        );

        expect(decision).toEqual({ kind: "allow", checked: true });
    });

    it("does not check a language outside the allowlist", async () => {
        const port = fakePort(invalid);

        const decision = await decideToolCall(writeEvent("README.md", "}"), deps(port));

        expect(decision).toEqual({ kind: "allow", checked: false });
        expect(port.calls).toHaveLength(0);
    });

    it("does not check an excluded path", async () => {
        const port = fakePort(invalid);

        const decision = await decideToolCall(
            writeEvent("docs/a.ts", "}"),
            deps(port, undefined, activeMode({ exclude: ["docs/**"] })),
        );

        expect(decision).toEqual({ kind: "allow", checked: false });
        expect(port.calls).toHaveLength(0);
    });

    it("reports an uncached grammar as unchecked", async () => {
        const decision = await decideToolCall(
            writeEvent("src/a.ts", "const a = 1;"),
            deps(fakePort({ kind: "valid" }, [])),
        );

        expect(decision).toEqual({ kind: "allow-unchecked", reason: "parser-not-cached" });
    });

    it("reports content above the size limit as unchecked", async () => {
        const decision = await decideToolCall(
            writeEvent("src/a.ts", "x".repeat(2_000)),
            deps(fakePort({ kind: "valid" })),
        );

        expect(decision).toEqual({ kind: "allow-unchecked", reason: "file-too-large" });
    });

    it("blocks an edit whose predicted result does not parse", async () => {
        const port = fakePort(invalid);

        const decision = await decideToolCall(
            editEvent("src/a.ts", [{ oldText: "const a = 1;", newText: "const a = ;" }]),
            deps(port, () => Promise.resolve("const a = 1;\n")),
        );

        expect(decision.kind).toBe("block");
        if (decision.kind !== "block") {
            throw new Error("expected a block");
        }
        expect(decision.view.completeness).toBe("complete");
        expect(port.calls).toHaveLength(1);
        expect(port.calls[0]?.content).toBe("const a = ;\n");
    });

    it("saves a long fault list and tells the model where it is", async () => {
        const faults = Array.from({ length: 30 }, (_, index) => ({
            position: { line: index + 1, column: 1 },
            detail: `unexpected "v${index}"`,
        }));
        const [first, ...rest] = faults;
        if (first === undefined) {
            throw new Error("expected a fault");
        }
        const saved: string[] = [];
        const deps30: GuardDeps = {
            ...deps(
                fakePort({
                    kind: "invalid",
                    report: { kind: "complete", faults: [first, ...rest] },
                }),
            ),
            saveFaultList: (content) => {
                saved.push(content);
                return Promise.resolve({ kind: "saved", path: "/tmp/pi-syntax-guard-abc.txt" });
            },
        };

        const decision = await decideToolCall(writeEvent("src/a.ts", "}"), deps30);

        if (decision.kind !== "block") {
            throw new Error("expected a block");
        }
        expect(saved).toHaveLength(1);
        expect(saved[0]?.split("\n")).toHaveLength(30);
        expect(decision.reason).toContain("Full list: /tmp/pi-syntax-guard-abc.txt");
        expect(decision.view.faults).toHaveLength(30);
    });

    it("stages a blocked write so the model can fix it in place", async () => {
        const staged: { path: string; content: string }[] = [];
        const content = `const a = ;\n${"// padding\n".repeat(300)}`;
        const largeDeps: GuardDeps = {
            ...deps(fakePort(invalid), undefined, activeMode({ maxFileBytes: 10_000 })),
            stageWrite: (target, body) => {
                staged.push({ path: target, content: body });
                return Promise.resolve({ path: "/tmp/pi-syntax-guard-abc/a.ts" });
            },
        };

        const decision = await decideToolCall(writeEvent("src/a.ts", content), largeDeps);

        if (decision.kind !== "block") {
            throw new Error("expected a block");
        }
        expect(staged).toHaveLength(1);
        expect(staged[0]?.path).toBe("/repo/src/a.ts");
        expect(staged[0]?.content).toBe(content);
        expect(decision.reason).toContain("[Staged copy: /tmp/pi-syntax-guard-abc/a.ts.");
    });

    it("stages nothing when the call was an edit", async () => {
        const staged: string[] = [];
        const editDeps: GuardDeps = {
            ...deps(fakePort(invalid), () => Promise.resolve("const a = 1;\n")),
            stageWrite: (target) => {
                staged.push(target);
                return Promise.resolve({ path: "/tmp/pi-syntax-guard-abc/a.ts" });
            },
        };

        const decision = await decideToolCall(
            editEvent("src/a.ts", [{ oldText: "const a = 1;", newText: "const a = ;" }]),
            editDeps,
        );

        expect(decision.kind).toBe("block");
        expect(staged).toEqual([]);
    });

    it("allows an edit whose predicted result parses", async () => {
        const decision = await decideToolCall(
            editEvent("src/a.ts", [{ oldText: "const a = 1;", newText: "const a = 2;" }]),
            deps(fakePort({ kind: "valid" }), () => Promise.resolve("const a = 1;\n")),
        );

        expect(decision).toEqual({ kind: "allow", checked: true });
    });

    it("reports an unpredictable edit as unchecked without parsing", async () => {
        const port = fakePort(invalid);

        const decision = await decideToolCall(
            editEvent("src/a.ts", [{ oldText: "not there", newText: "x" }]),
            deps(port, () => Promise.resolve("const a = 1;\n")),
        );

        expect(decision).toEqual({ kind: "allow-unchecked", reason: "edits-unpredictable" });
        expect(port.calls).toHaveLength(0);
    });

    it("reports an unreadable edit target as unchecked", async () => {
        const decision = await decideToolCall(
            editEvent("src/a.ts", [{ oldText: "a", newText: "b" }]),
            deps(fakePort(invalid), () => Promise.resolve(undefined)),
        );

        expect(decision).toEqual({ kind: "allow-unchecked", reason: "file-unreadable" });
    });

    it("reports a malformed edit payload as unpredictable", async () => {
        const malformed = [
            { oldText: 1, newText: "b" },
        ] as unknown as EditToolCallEvent["input"]["edits"];

        const decision = await decideToolCall(
            editEvent("src/a.ts", malformed),
            deps(fakePort(invalid), () => Promise.resolve("const a = 1;\n")),
        );

        expect(decision).toEqual({ kind: "allow-unchecked", reason: "edits-unpredictable" });
    });

    it("ignores tools it does not own", async () => {
        const bashEvent = {
            type: "tool_call",
            toolCallId: "call-3",
            toolName: "bash",
            input: { command: "rm -rf /" },
        } as const;

        const decision = await decideToolCall(bashEvent, deps(fakePort(invalid)));

        expect(decision).toEqual({ kind: "allow", checked: false });
    });

    it("leaves every call alone when disabled", async () => {
        const decision = await decideToolCall(
            writeEvent("src/a.ts", "}"),
            deps(fakePort(invalid), undefined, { kind: "disabled" }),
        );

        expect(decision).toEqual({ kind: "allow", checked: false });
    });

    it("allows the call when the guard itself fails", async () => {
        const brokenPort: ParserPort = {
            cachedLanguages: () => {
                throw new Error("native module vanished");
            },
            parse: () => ({ kind: "valid" }),
        };

        const decision = await decideToolCall(writeEvent("src/a.ts", "}"), deps(brokenPort));

        expect(decision).toEqual({ kind: "allow-unchecked", reason: "internal-error" });
    });
});
