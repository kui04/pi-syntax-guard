import type {
    ExtensionAPI,
    ExtensionContext,
    ToolCallEvent,
    ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import piSyntaxGuard, { type GuardWiring } from "../src/index.ts";
import type { PackFacade, PackNode, PackParser, PackTree } from "../src/languages.ts";
import type { ParserOutcome, ParserPort } from "../src/parser.ts";
import { DEFAULT_WARM_LANGUAGES } from "../src/settings.ts";
import { BUILTIN_LANGUAGES, type KnownLanguage } from "../src/types.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;
type CommandHandler = (args: string, ctx: unknown) => Promise<void>;

interface Harness {
    readonly pi: ExtensionAPI;
    readonly handlers: Map<string, Handler>;
    readonly commands: Map<string, CommandHandler>;
}

function fakePi(): Harness {
    const handlers = new Map<string, Handler>();
    const commands = new Map<string, CommandHandler>();
    const pi = {
        on: (name: string, handler: Handler) => {
            handlers.set(name, handler);
            return () => undefined;
        },
        registerCommand: (name: string, options: { handler: CommandHandler }) => {
            commands.set(name, options.handler);
        },
    } as unknown as ExtensionAPI;
    return { pi, handlers, commands };
}

interface Ui {
    readonly statuses: string[];
    readonly notices: { message: string; level: string }[];
}

function fakeContext(): { ctx: ExtensionContext; ui: Ui } {
    const statuses: string[] = [];
    const notices: { message: string; level: string }[] = [];
    const ctx = {
        cwd: "/repo",
        hasUI: true,
        ui: {
            setStatus: (_key: string, value: string) => statuses.push(value),
            notify: (message: string, level: string) => notices.push({ message, level }),
        },
    } as unknown as ExtensionContext;
    return { ctx, ui: { statuses, notices } };
}

const unusedNode: PackNode = {
    kind: () => "ERROR",
    startByte: () => 0,
    endByte: () => 0,
    startPosition: () => ({ row: 0, column: 0 }),
    isMissing: () => false,
    isError: () => false,
    hasError: () => false,
    childCount: () => 0,
    child: () => null,
};

function unusedParser(): PackParser {
    const tree: PackTree = { rootNode: () => unusedNode };
    return { setParseTimeoutMs: () => undefined, parse: () => tree };
}

const knownNames = new Set<string>([...BUILTIN_LANGUAGES, "haskell"]);

function fakePack(): PackFacade {
    return {
        detectLanguageFromPath: (path) =>
            path.endsWith(".ts") ? "typescript" : path.endsWith(".md") ? "markdown" : null,
        hasLanguage: (name) => knownNames.has(name),
        downloadedLanguages: () => ["typescript"],
        getParser: unusedParser,
    };
}

function fakeParser(
    outcome: ParserOutcome,
    cached: readonly string[] = ["typescript"],
): ParserPort {
    return {
        cachedLanguages: () => new Set(cached),
        parse: () => outcome,
    };
}

interface TestWiring extends GuardWiring {
    readonly warmCalls: string[][];
}

function testWiring(
    settings: unknown,
    parser: ParserPort = fakeParser({ kind: "valid" }),
    pack: Promise<PackFacade> = Promise.resolve(fakePack()),
): TestWiring {
    const warmCalls: string[][] = [];
    return {
        warmCalls,
        readSettings: () => settings,
        loadPack: () => pack,
        createParser: () => parser,
        warm: (languages: readonly KnownLanguage[]) => {
            warmCalls.push([...languages]);
            return Promise.resolve({ kind: "warmed", languages: [...languages] });
        },
    };
}

function writeEvent(content: string): ToolCallEvent {
    return {
        type: "tool_call",
        toolCallId: "call-1",
        toolName: "write",
        input: { path: "src/a.ts", content },
    };
}

const invalid: ParserOutcome = {
    kind: "invalid",
    faults: [{ position: { line: 1, column: 1 }, detail: 'missing "}"' }],
};

describe("extension wiring", () => {
    it("shows the language count and warms the default list on session start", async () => {
        const { pi, handlers } = fakePi();
        const wiring = testWiring(undefined);
        const { ctx, ui } = fakeContext();
        piSyntaxGuard(pi, wiring);

        await handlers.get("session_start")?.({}, ctx);

        expect(ui.statuses).toEqual([`syntax-guard: ${BUILTIN_LANGUAGES.length} langs`]);
        await vi.waitFor(() => {
            expect(wiring.warmCalls).toEqual([[...DEFAULT_WARM_LANGUAGES]]);
        });
    });

    it("reports a disabled guard and skips warm-up", async () => {
        const { pi, handlers } = fakePi();
        const wiring = testWiring({ enabled: false });
        const { ctx, ui } = fakeContext();
        piSyntaxGuard(pi, wiring);

        await handlers.get("session_start")?.({}, ctx);

        expect(ui.statuses).toEqual(["syntax-guard: off"]);
        expect(wiring.warmCalls).toEqual([]);
    });

    it("reports configuration warnings once", async () => {
        const { pi, handlers } = fakePi();
        const { ctx, ui } = fakeContext();
        piSyntaxGuard(pi, testWiring({ exclude: "docs/**" }));

        await handlers.get("session_start")?.({}, ctx);

        const warnings = ui.notices.filter((notice) => notice.level === "warning");
        expect(warnings).toHaveLength(1);
        expect(warnings[0]?.message).toContain("syntax-guard.exclude");
    });

    it("degrades to unchecked when the native pack cannot load", async () => {
        const { pi, handlers } = fakePi();
        const wiring = testWiring(
            undefined,
            fakeParser({ kind: "valid" }),
            Promise.reject(new Error("no binding")),
        );
        const { ctx, ui } = fakeContext();
        piSyntaxGuard(pi, wiring);

        await handlers.get("session_start")?.({}, ctx);
        const result = await handlers.get("tool_call")?.(writeEvent("}"), ctx);

        expect(ui.statuses).toEqual(["syntax-guard: unavailable"]);
        expect(ui.notices[0]?.message).toContain("no binding");
        expect(result).toBeUndefined();
    });

    it("blocks a tool call and passes the reason to pi", async () => {
        const { pi, handlers } = fakePi();
        const { ctx } = fakeContext();
        piSyntaxGuard(pi, testWiring(undefined, fakeParser(invalid)));
        await handlers.get("session_start")?.({}, ctx);

        const result = (await handlers.get("tool_call")?.(
            writeEvent("}"),
            ctx,
        )) as ToolCallEventResult;

        expect(result.block).toBe(true);
        expect(result.reason).toContain("/repo/src/a.ts:1:1");
    });

    it("notifies only once per unchecked reason", async () => {
        const { pi, handlers } = fakePi();
        const { ctx, ui } = fakeContext();
        piSyntaxGuard(pi, testWiring(undefined, fakeParser({ kind: "valid" }, [])));
        await handlers.get("session_start")?.({}, ctx);
        ui.notices.length = 0;

        await handlers.get("tool_call")?.(writeEvent("const a = 1;"), ctx);
        await handlers.get("tool_call")?.(writeEvent("const a = 2;"), ctx);

        expect(ui.notices.filter((notice) => notice.message.includes("unchecked"))).toHaveLength(1);
    });

    it("prints status with the effective list and cached grammars", async () => {
        const { pi, handlers, commands } = fakePi();
        const { ctx, ui } = fakeContext();
        piSyntaxGuard(
            pi,
            testWiring(undefined, fakeParser({ kind: "valid" }, ["json", "typescript"])),
        );
        await handlers.get("session_start")?.({}, ctx);
        ui.notices.length = 0;

        await commands.get("syntax-guard")?.("status", ctx);

        const message = ui.notices[0]?.message ?? "";
        expect(message).toContain(`${BUILTIN_LANGUAGES.length} languages`);
        expect(message).toContain("checking: typescript");
        expect(message).toContain("cached grammars: json, typescript");
    });

    it("warms only the languages named on the command line", async () => {
        const { pi, handlers, commands } = fakePi();
        const wiring = testWiring(undefined);
        const { ctx } = fakeContext();
        piSyntaxGuard(pi, wiring);
        await handlers.get("session_start")?.({}, ctx);
        wiring.warmCalls.length = 0;

        await commands.get("syntax-guard")?.("warm typescript", ctx);

        expect(wiring.warmCalls).toEqual([["typescript"]]);
    });

    it("rejects a warm request for a language outside the allowlist", async () => {
        const { pi, handlers, commands } = fakePi();
        const wiring = testWiring(undefined);
        const { ctx, ui } = fakeContext();
        piSyntaxGuard(pi, wiring);
        await handlers.get("session_start")?.({}, ctx);
        wiring.warmCalls.length = 0;
        ui.notices.length = 0;

        await commands.get("syntax-guard")?.("warm elixir", ctx);

        expect(wiring.warmCalls).toEqual([]);
        expect(ui.notices[0]?.message).toContain("nothing to warm");
    });

    it("warms the configured list when no language is named", async () => {
        const { pi, handlers, commands } = fakePi();
        const wiring = testWiring(undefined);
        const { ctx } = fakeContext();
        piSyntaxGuard(pi, wiring);
        await handlers.get("session_start")?.({}, ctx);
        wiring.warmCalls.length = 0;

        await commands.get("syntax-guard")?.("warm", ctx);

        expect(wiring.warmCalls).toEqual([[...DEFAULT_WARM_LANGUAGES]]);
    });
});
