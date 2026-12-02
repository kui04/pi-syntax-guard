import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { getCapabilities, hyperlink, Text } from "@earendil-works/pi-tui";
import { faultLabel, PARTIAL_FAULTS_NOTE } from "./block-view.ts";
import type { FaultSummary } from "./types.ts";

/** Retained blocks per session. Older entries only matter for scrolled-back rows. */
export const MAX_RECORDED_VIEWS = 256;

/** Fault lines a collapsed block shows before the expand hint takes over. */
export const MAX_COLLAPSED_FAULTS = 5;

/** Maps a tool call id to the structured view of a guard block in this session. */
export interface BlockViewRegistry {
    record(toolCallId: string, summary: FaultSummary): void;
    lookup(toolCallId: string): FaultSummary | undefined;
    clear(): void;
}

type RenderResultFn = NonNullable<ToolRenderers["renderResult"]>;
type RenderResultOptions = Parameters<RenderResultFn>[1];
type RenderTheme = Parameters<RenderResultFn>[2];
type RenderContext = Parameters<RenderResultFn>[3];
type DisplayComponent = ReturnType<RenderResultFn>;
type ToolRendererResolver = Parameters<ExtensionAPI["registerToolRenderer"]>[0];

/**
 * Builds the session-scoped registry.
 *
 * Only a confirmed guard block writes to it, so a renderer hit proves the
 * result belongs to this extension without parsing untrusted result text.
 *
 * @returns A registry that drops the oldest entry once it is full.
 * @throws Never.
 */
export function createBlockViewRegistry(): BlockViewRegistry {
    const views = new Map<string, FaultSummary>();

    return {
        record(toolCallId, summary) {
            if (views.size >= MAX_RECORDED_VIEWS) {
                const oldest = views.keys().next();
                if (!oldest.done) {
                    views.delete(oldest.value);
                }
            }
            views.set(toolCallId, summary);
        },
        lookup: (toolCallId) => views.get(toolCallId),
        clear: () => {
            views.clear();
        },
    };
}

/** Links the position to the file so a click opens it, as pi does for its own tool paths. */
function positionText(
    summary: FaultSummary,
    line: number,
    column: number,
    theme: RenderTheme,
    cwd: string,
): string {
    const styled = theme.fg("error", faultLabel(summary, line, column));
    if (!getCapabilities().hyperlinks) {
        return styled;
    }
    return hyperlink(styled, pathToFileURL(resolve(cwd, summary.path)).href);
}

/**
 * Builds the backgrounded, aligned result component for one guard block.
 *
 * A collapsed block follows the same shape as pi's own renderers: the first
 * faults, then the `app.tools.expand` hint. Expanding shows every fault.
 *
 * @param summary Structured view of the block.
 * @param options Expansion state, toggled by `app.tools.expand`.
 * @param theme Active theme, providing `fg`, `bg`, and the `toolErrorBg` token.
 * @param context Render context, providing `cwd` for links and the expand key text.
 * @returns A component whose lines all carry the error background.
 * @throws Never.
 */
export function createBlockComponent(
    summary: FaultSummary,
    options: RenderResultOptions,
    theme: RenderTheme,
    context: RenderContext,
): DisplayComponent {
    const visible = options.expanded
        ? summary.faults
        : summary.faults.slice(0, MAX_COLLAPSED_FAULTS);
    const lines = visible.map((fault) => {
        const position = positionText(
            summary,
            fault.position.line,
            fault.position.column,
            theme,
            context.cwd,
        );
        return `${position}  ${theme.fg("error", fault.detail)}`;
    });

    const hidden = summary.faults.length - visible.length;
    if (hidden > 0) {
        const hint = context.keyHint("app.tools.expand", "to expand");
        lines.push(theme.fg("muted", `... (${hidden} more, ${hint})`));
    }
    if (summary.completeness === "partial") {
        lines.push(theme.fg("error", PARTIAL_FAULTS_NOTE));
    }

    // The trailing newline keeps one backgrounded line after the text, so the
    // block closes with the same padding the built-in renderers leave.
    return new Text(`${lines.join("\n")}\n`, 1, 0, (line) => theme.bg("toolErrorBg", line));
}

/**
 * Recolours the `edit` call header, which otherwise keeps its success background
 * because its diff preview rendered without error.
 *
 * @param component Header component from the built-in renderer.
 * @param theme Active theme, providing the `toolErrorBg` token.
 * @param isError Whether the tool result failed.
 * @returns The same component, recoloured when it can be.
 * @throws Never.
 */
function applyErrorBackground(
    component: DisplayComponent,
    theme: RenderTheme,
    isError: boolean,
): DisplayComponent {
    if (!isError || !("setBgFn" in component)) {
        return component;
    }
    const { setBgFn } = component;
    if (typeof setBgFn !== "function") {
        return component;
    }
    setBgFn.call(component, (text: string) => theme.bg("toolErrorBg", text));
    return component;
}

function wrapRenderers(
    base: ToolRenderers | undefined,
    lookup: (context: RenderContext) => FaultSummary | undefined,
): ToolRenderers {
    const baseCall = base?.renderCall;
    const baseResult = base?.renderResult;

    const renderCall: ToolRenderers["renderCall"] =
        baseCall === undefined
            ? undefined
            : (args, theme, context) =>
                  applyErrorBackground(baseCall(args, theme, context), theme, context.isError);

    const renderResult: ToolRenderers["renderResult"] =
        baseResult === undefined
            ? undefined
            : (result, options, theme, context) => {
                  const view = context.isError ? lookup(context) : undefined;
                  return view === undefined
                      ? baseResult(result, options, theme, context)
                      : createBlockComponent(view, options, theme, context);
              };

    return { ...base, renderCall, renderResult };
}

/**
 * Wraps the `edit` renderers.
 *
 * `write` is left to pi: it appends its error text to the component that already
 * holds the call, so the text inherits the call's background. `edit` builds a
 * separate result container and keeps the success background, which needs the
 * block drawn here.
 *
 * @param registry Session-scoped guard blocks.
 * @returns A resolver for `pi.registerToolRenderer`.
 * @throws Never.
 */
export function createBlockRenderer(registry: BlockViewRegistry): ToolRendererResolver {
    const lookup = (context: RenderContext): FaultSummary | undefined =>
        registry.lookup(context.toolCallId);

    return (toolName, next) => (toolName === "edit" ? wrapRenderers(next(), lookup) : next());
}
