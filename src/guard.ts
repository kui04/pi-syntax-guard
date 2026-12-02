import { relative } from "node:path";
import {
    isToolCallEventType,
    type EditToolCallEvent,
    type ToolCallEvent,
} from "@earendil-works/pi-coding-agent";
import { toFaultSummary } from "./block-view.ts";
import { isExcluded } from "./exclude.ts";
import { resolveLanguage } from "./languages.ts";
import { formatBlockedCall, spillFaults } from "./block-view.ts";
import { asAbsolutePath } from "./paths.ts";
import { checkSyntax, type ParserPort } from "./parser.ts";
import { predictEditContent, toTextEdits } from "./predict.ts";
import type {
    AbsolutePath,
    Candidate,
    FaultListSave,
    GuardConfig,
    GuardDecision,
    GuardMode,
    KnownLanguage,
    StagedWrite,
    SyntaxVerdict,
    ToolKind,
} from "./types.ts";

/** Everything the decision needs; every effect is a port so tests stay in-process. */
export interface GuardDeps {
    /** Session working directory; relative tool paths resolve from here. */
    readonly cwd: string;
    readonly mode: GuardMode;
    readonly parser: ParserPort;
    /** Pack language detection; injected so the core needs no native module. */
    readonly detectLanguage: (path: string) => string | null;
    /** Reads a file for `edit` prediction; `undefined` when it cannot be read. */
    readonly readFile: (path: AbsolutePath) => Promise<string | undefined>;
    /** Saves a fault list too long to carry inline; never throws. */
    readonly saveFaultList: (content: string) => Promise<FaultListSave>;
    /** Saves a blocked `write` so the model can repair it in place; never throws. */
    readonly stageWrite: (path: AbsolutePath, content: string) => Promise<StagedWrite | undefined>;
}

function limits(config: GuardConfig): { maxFileBytes: number; parseTimeoutMs: number } {
    return { maxFileBytes: config.maxFileBytes, parseTimeoutMs: config.parseTimeoutMs };
}

function notEligible(): GuardDecision {
    return { kind: "allow", checked: false };
}

async function verdictToDecision(
    candidate: Candidate,
    verdict: SyntaxVerdict,
    deps: GuardDeps,
    tool: ToolKind,
): Promise<GuardDecision> {
    switch (verdict.kind) {
        case "valid":
            return { kind: "allow", checked: true };
        case "unchecked":
            return { kind: "allow-unchecked", reason: verdict.reason };
        case "invalid": {
            const summary = toFaultSummary(deps.cwd, candidate.path, verdict.report);
            const spill = await spillFaults(summary, deps.saveFaultList);
            // Only a blocked `write` loses the model's work: an `edit` payload is
            // already incremental, so staging it would add a file for nothing.
            const staged =
                tool === "write"
                    ? await deps.stageWrite(candidate.path, candidate.content)
                    : undefined;
            return {
                kind: "block",
                reason: formatBlockedCall(summary, spill, staged),
                view: summary,
            };
        }
    }
}

interface Target {
    readonly path: AbsolutePath;
    readonly language: KnownLanguage;
}

/** Resolves path, exclusion, and language once for both tools. */
function resolveTarget(rawPath: string, deps: GuardDeps, config: GuardConfig): Target | undefined {
    const path = asAbsolutePath(deps.cwd, rawPath);
    if (isExcluded(relative(deps.cwd, path), config.exclude)) {
        return undefined;
    }
    const language = resolveLanguage(rawPath, config.languages, deps.detectLanguage);
    if (language === undefined) {
        return undefined;
    }
    return { path, language };
}

async function judge(
    target: Target,
    content: string,
    deps: GuardDeps,
    config: GuardConfig,
    tool: ToolKind,
): Promise<GuardDecision> {
    const candidate: Candidate = { path: target.path, language: target.language, content };
    return verdictToDecision(
        candidate,
        checkSyntax(candidate, deps.parser, limits(config)),
        deps,
        tool,
    );
}

async function decideEdit(
    input: EditToolCallEvent["input"],
    deps: GuardDeps,
    config: GuardConfig,
): Promise<GuardDecision> {
    const target = resolveTarget(input.path, deps, config);
    if (target === undefined) {
        return notEligible();
    }

    const original = await deps.readFile(target.path);
    if (original === undefined) {
        return { kind: "allow-unchecked", reason: "file-unreadable" };
    }

    const edits = toTextEdits(input.edits);
    if (edits === undefined) {
        return { kind: "allow-unchecked", reason: "edits-unpredictable" };
    }

    const prediction = predictEditContent(original, edits);
    if (prediction.kind === "unpredictable") {
        return { kind: "allow-unchecked", reason: prediction.reason };
    }

    return judge(target, prediction.content, deps, config, "edit");
}

async function decide(event: ToolCallEvent, deps: GuardDeps): Promise<GuardDecision> {
    if (deps.mode.kind === "disabled") {
        return notEligible();
    }
    const config = deps.mode.config;

    if (isToolCallEventType("write", event)) {
        const target = resolveTarget(event.input.path, deps, config);
        if (target === undefined) {
            return notEligible();
        }
        return judge(target, event.input.content, deps, config, "write");
    }

    if (isToolCallEventType("edit", event)) {
        return decideEdit(event.input, deps, config);
    }

    return notEligible();
}

/**
 * Decides what to do with one tool call.
 *
 * `write` carries the whole file, so its content is parsed directly. `edit`
 * needs the file on disk, so the call is applied in memory first. A call that
 * the guard cannot predict, read, or parse is allowed and reported as unchecked.
 *
 * @param event The tool call pi is about to run.
 * @param deps Session cwd, guard mode, and the effect ports.
 * @returns `block` only when the predicted content has a proven syntax fault.
 * @throws Never: an internal failure allows the call.
 */
export async function decideToolCall(
    event: ToolCallEvent,
    deps: GuardDeps,
): Promise<GuardDecision> {
    try {
        return await decide(event, deps);
    } catch (error: unknown) {
        // A guard bug must never block work, and must never be silent either.
        console.error("pi-syntax-guard: internal error", error);
        return { kind: "allow-unchecked", reason: "internal-error" };
    }
}
