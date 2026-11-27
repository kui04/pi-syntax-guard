import { relative } from "node:path";
import {
    isToolCallEventType,
    type EditToolCallEvent,
    type ToolCallEvent,
} from "@earendil-works/pi-coding-agent";
import { isExcluded } from "./exclude.ts";
import { resolveLanguage } from "./languages.ts";
import { formatBlockedCall } from "./messages.ts";
import { asAbsolutePath } from "./paths.ts";
import { checkSyntax, type ParserPort } from "./parser.ts";
import { predictEditContent, toTextEdits } from "./predict.ts";
import type {
    AbsolutePath,
    Candidate,
    GuardConfig,
    GuardDecision,
    GuardMode,
    KnownLanguage,
    SyntaxVerdict,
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
}

function limits(config: GuardConfig): { maxFileBytes: number; parseTimeoutMs: number } {
    return { maxFileBytes: config.maxFileBytes, parseTimeoutMs: config.parseTimeoutMs };
}

function notEligible(): GuardDecision {
    return { kind: "allow", checked: false };
}

function verdictToDecision(candidate: Candidate, verdict: SyntaxVerdict): GuardDecision {
    switch (verdict.kind) {
        case "valid":
            return { kind: "allow", checked: true };
        case "invalid":
            return { kind: "block", reason: formatBlockedCall(candidate.path, verdict.faults) };
        case "unchecked":
            return { kind: "allow-unchecked", reason: verdict.reason };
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

function judge(
    target: Target,
    content: string,
    deps: GuardDeps,
    config: GuardConfig,
): GuardDecision {
    const candidate: Candidate = { path: target.path, language: target.language, content };
    return verdictToDecision(candidate, checkSyntax(candidate, deps.parser, limits(config)));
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

    return judge(target, prediction.content, deps, config);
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
        return judge(target, event.input.content, deps, config);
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
export function decideToolCall(event: ToolCallEvent, deps: GuardDeps): Promise<GuardDecision> {
    return decide(event, deps).catch((error: unknown) => {
        // A guard bug must never block work, and must never be silent either.
        console.error("pi-syntax-guard: internal error", error);
        return { kind: "allow-unchecked", reason: "internal-error" };
    });
}
