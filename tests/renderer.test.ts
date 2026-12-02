import { setCapabilities, type Component } from "@earendil-works/pi-tui";
import { afterEach, describe, expect, it } from "vitest";
import {
    createBlockComponent,
    createBlockRenderer,
    createBlockViewRegistry,
    MAX_COLLAPSED_FAULTS,
    MAX_RECORDED_VIEWS,
} from "../src/renderer.ts";
import { PARTIAL_FAULTS_NOTE, toFaultSummary } from "../src/block-view.ts";
import { asAbsolutePath } from "../src/paths.ts";
import type { FaultReport, FaultSummary, SyntaxFault, SyntaxFaults } from "../src/types.ts";

/** Records the theme tokens a renderer asks for, without depending on a real theme. */
function fakeTheme(): {
    readonly bgTokens: string[];
    fg(color: string, text: string): string;
    bg(color: string, text: string): string;
} {
    const bgTokens: string[] = [];
    return {
        bgTokens,
        fg: (_color, text) => text,
        bg: (color, text) => {
            bgTokens.push(color);
            return `\u001b[48;5;52m${text}\u001b[0m`;
        },
    };
}

function faultsOf(count: number): SyntaxFaults {
    const all: SyntaxFault[] = Array.from({ length: count }, (_, index) => ({
        position: { line: index + 1, column: 9 },
        detail: `unexpected "v${index}"`,
    }));
    const [first, ...rest] = all;
    if (first === undefined) {
        throw new Error("a fault list must not be empty");
    }
    return [first, ...rest];
}

function summaryOf(count = 1): FaultSummary {
    const report: FaultReport = { kind: "complete", faults: faultsOf(count) };
    return toFaultSummary("/repo", asAbsolutePath("/repo", "src/a.ts"), report);
}

function partialSummaryOf(count = 3): FaultSummary {
    return toFaultSummary("/repo", asAbsolutePath("/repo", "src/a.ts"), {
        kind: "partial",
        faults: faultsOf(count),
    });
}

function renderLines(component: Component): readonly string[] {
    return component.render(80);
}

function plain(lines: readonly string[]): string[] {
    return lines.map((line) =>
        line
            .replace(/\u001b\[[0-9;]*m/g, "")
            .replace(/\u001b\]8;;[^\u0007\u001b]*(\u0007|\u001b\\)?/g, ""),
    );
}

const context = {
    cwd: "/repo",
    toolCallId: "call-1",
    isError: true,
    state: {},
    keyHint: (keybinding: string, description: string) => `${keybinding} ${description}`,
} as never;

const editBase = {
    renderCall: (): Component => ({ render: () => ["base-call"], invalidate: () => undefined }),
    renderResult: (): Component => ({ render: () => ["base-result"], invalidate: () => undefined }),
};

describe("createBlockViewRegistry", () => {
    afterEach(() => {
        setCapabilities({ images: null, trueColor: true, hyperlinks: true });
    });

    it("stores a view for one tool call and clears the session", () => {
        const registry = createBlockViewRegistry();
        const summary = summaryOf();

        registry.record("call-1", summary);

        expect(registry.lookup("call-1")).toBe(summary);
        registry.clear();
        expect(registry.lookup("call-1")).toBeUndefined();
    });

    it("drops the oldest view once it is full", () => {
        const registry = createBlockViewRegistry();
        for (let index = 0; index < MAX_RECORDED_VIEWS + 1; index += 1) {
            registry.record(`call-${index}`, summaryOf());
        }

        expect(registry.lookup("call-0")).toBeUndefined();
        expect(registry.lookup(`call-${MAX_RECORDED_VIEWS}`)).toBeDefined();
    });
});

describe("createBlockComponent", () => {
    it("renders the fault lines on the error background", () => {
        const theme = fakeTheme();
        const component = createBlockComponent(
            summaryOf(),
            { expanded: false, isPartial: false },
            theme as never,
            context,
        );
        const lines = renderLines(component);

        expect(plain(lines).join("\n")).toContain('src/a.ts:1:9  unexpected "v0"');
        for (const line of lines) {
            expect(line).toContain("\u001b[48;5;52m");
        }
        expect(new Set(theme.bgTokens)).toEqual(new Set(["toolErrorBg"]));
    });

    it("leaves a trailing backgrounded line so the block closes cleanly", () => {
        const component = createBlockComponent(
            summaryOf(),
            { expanded: false, isPartial: false },
            fakeTheme() as never,
            context,
        );
        const lines = plain(renderLines(component));

        const last = lines.at(-1);
        expect(last).toBeDefined();
        expect(last?.trim()).toBe("");
    });

    it("collapses a long list and points at the expand key", () => {
        const component = createBlockComponent(
            summaryOf(8),
            { expanded: false, isPartial: false },
            fakeTheme() as never,
            context,
        );
        const lines = plain(renderLines(component)).map((line) => line.trim());

        expect(lines).toContain(
            `src/a.ts:${MAX_COLLAPSED_FAULTS}:9  unexpected "v${MAX_COLLAPSED_FAULTS - 1}"`,
        );
        expect(lines.join("\n")).not.toContain(`unexpected "v${MAX_COLLAPSED_FAULTS}"`);
        expect(lines).toContain(
            `... (${8 - MAX_COLLAPSED_FAULTS} more, app.tools.expand to expand)`,
        );
    });

    it("shows every fault once expanded", () => {
        const component = createBlockComponent(
            summaryOf(8),
            { expanded: true, isPartial: false },
            fakeTheme() as never,
            context,
        );
        const text = plain(renderLines(component)).join("\n");

        expect(text).toContain('src/a.ts:8:9  unexpected "v7"');
        expect(text).not.toContain("more,");
    });

    it("carries the row's only fold marker", () => {
        const component = createBlockComponent(
            summaryOf(8),
            { expanded: false, isPartial: false },
            fakeTheme() as never,
            context,
        );

        const hints = plain(renderLines(component)).filter((line) =>
            line.includes("app.tools.expand"),
        );
        expect(hints).toHaveLength(1);
        expect(hints[0]?.trim()).toBe(
            `... (${8 - MAX_COLLAPSED_FAULTS} more, app.tools.expand to expand)`,
        );
    });

    it("shows no hint when nothing is hidden", () => {
        const component = createBlockComponent(
            summaryOf(MAX_COLLAPSED_FAULTS),
            { expanded: false, isPartial: false },
            fakeTheme() as never,
            context,
        );

        expect(plain(renderLines(component)).join("\n")).not.toContain("more,");
    });

    it("says so when the parser stopped before the end of the file", () => {
        const component = createBlockComponent(
            partialSummaryOf(),
            { expanded: false, isPartial: false },
            fakeTheme() as never,
            context,
        );

        expect(plain(renderLines(component)).join("\n")).toContain(PARTIAL_FAULTS_NOTE);
    });

    it("links the position to the file when the terminal supports it", () => {
        setCapabilities({ images: null, trueColor: true, hyperlinks: true });

        const lines = renderLines(
            createBlockComponent(
                summaryOf(),
                { expanded: false, isPartial: false },
                fakeTheme() as never,
                context,
            ),
        );

        expect(lines.join("\n")).toContain("file:///repo/src/a.ts");
    });

    it("leaves the position unlinked when the terminal cannot show links", () => {
        setCapabilities({ images: null, trueColor: true, hyperlinks: false });

        const lines = renderLines(
            createBlockComponent(
                summaryOf(),
                { expanded: false, isPartial: false },
                fakeTheme() as never,
                context,
            ),
        );

        expect(lines.join("\n")).not.toContain("file://");
    });
});

describe("createBlockRenderer", () => {
    it("leaves tools it does not own untouched", () => {
        const resolve = createBlockRenderer(createBlockViewRegistry());

        const renderers = resolve("bash", () => undefined);

        expect(renderers).toBeUndefined();
    });

    it("leaves the host fallback in charge when the tool has no renderer", () => {
        const renderers = createBlockRenderer(createBlockViewRegistry())("edit", () => undefined);

        expect(renderers?.renderResult).toBeUndefined();
        expect(renderers?.renderCall).toBeUndefined();
    });

    it("delegates an ordinary edit error to the built-in renderer", () => {
        const registry = createBlockViewRegistry();
        const resolve = createBlockRenderer(registry);
        const renderers = resolve("edit", () => editBase);
        if (renderers?.renderResult === undefined) {
            throw new Error("expected a wrapped renderResult");
        }

        const component = renderers.renderResult(
            { content: [{ type: "text", text: "oldText not found" }], details: undefined },
            { expanded: false, isPartial: false },
            fakeTheme() as never,
            { cwd: "/repo", toolCallId: "call-1", isError: true } as never,
        );

        expect(renderLines(component)).toEqual(["base-result"]);
    });

    it("draws a recorded block instead of the built-in error text", () => {
        const registry = createBlockViewRegistry();
        registry.record("call-1", summaryOf());
        const renderers = createBlockRenderer(registry)("edit", () => editBase);
        if (renderers?.renderResult === undefined) {
            throw new Error("expected a wrapped renderResult");
        }

        const component = renderers.renderResult(
            {
                content: [{ type: "text", text: "pi-syntax-guard blocked this call" }],
                details: undefined,
            },
            { expanded: false, isPartial: false },
            fakeTheme() as never,
            { cwd: "/repo", toolCallId: "call-1", isError: true } as never,
        );

        const text = plain(renderLines(component)).join("\n");
        expect(text).toContain('src/a.ts:1:9  unexpected "v0"');
        expect(text).not.toContain("blocked this call");
    });

    it("paints the call header red once the guard blocked the call", () => {
        const backgrounds: ((text: string) => string)[] = [];
        const backgroundable = {
            render: () => ["base-call"],
            invalidate: () => undefined,
            setBgFn(bgFn: (text: string) => string) {
                backgrounds.push(bgFn);
            },
        } satisfies Component & { setBgFn(bgFn: (text: string) => string): void };
        const theme = fakeTheme();
        const renderers = createBlockRenderer(createBlockViewRegistry())("edit", () => ({
            ...editBase,
            renderCall: () => backgroundable,
        }));
        if (renderers?.renderCall === undefined) {
            throw new Error("expected a wrapped renderCall");
        }

        renderers.renderCall(
            { path: "src/a.ts" },
            theme as never,
            {
                cwd: "/repo",
                toolCallId: "call-1",
                isError: true,
            } as never,
        );

        const applied = backgrounds.at(-1);
        expect(applied).toBeDefined();
        expect(applied?.("x")).toContain("\u001b[48;5;52m");
        expect(theme.bgTokens).toContain("toolErrorBg");
    });
});
