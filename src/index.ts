import { readFile } from "node:fs/promises";
import {
    SettingsManager,
    type ExtensionAPI,
    type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { decideToolCall } from "./guard.ts";
import { createAllowlist, loadPack, type PackFacade } from "./languages.ts";
import { createNativeParserPort, type ParserPort } from "./parser.ts";
import { saveFaultList } from "./faults-file.ts";
import { stageWrite } from "./staged-write.ts";
import { createBlockRenderer, createBlockViewRegistry } from "./renderer.ts";
import { loadGuardMode, type ParsedGuardMode } from "./settings.ts";
import type { AbsolutePath, GuardConfig, GuardMode, KnownLanguage } from "./types.ts";
import { warmLanguages, type WarmOutcome } from "./warm.ts";

/** Effects the wiring needs; tests replace them to stay in-process. */
export interface GuardWiring {
    /** Reads the `syntax-guard` settings value for a session. */
    readSettings(cwd: string): unknown;
    /** Loads the native pack; rejects when the platform has no binding. */
    loadPack(): Promise<PackFacade>;
    createParser(pack: PackFacade): ParserPort;
    warm(languages: readonly KnownLanguage[]): Promise<WarmOutcome>;
}

/** Casts once: the settings key is extension-owned, so pi's type does not name it. */
function readGuardSettings(cwd: string): unknown {
    const settings = SettingsManager.create(cwd).getSettings();
    return (settings as unknown as Record<string, unknown>)["syntax-guard"];
}

function defaultWiring(): GuardWiring {
    return {
        readSettings: readGuardSettings,
        loadPack,
        createParser: createNativeParserPort,
        warm: (languages) => warmLanguages(languages),
    };
}

/** Used before the pack loads and when it cannot load, so no call reaches native code. */
const unavailablePort: ParserPort = {
    cachedLanguages: () => new Set<string>(),
    parse: () => ({ kind: "failed", message: "language pack is unavailable" }),
};

function loadMode(wiring: GuardWiring, cwd: string, pack: PackFacade): ParsedGuardMode {
    return loadGuardMode(wiring.readSettings(cwd), (names) =>
        createAllowlist(names, (name) => pack.hasLanguage(name)),
    );
}

function statusText(mode: GuardMode): string {
    if (mode.kind === "disabled") {
        return "syntax-guard: off";
    }
    return `syntax-guard: ${mode.config.languages.names.length} langs`;
}

function warmNotice(outcome: WarmOutcome): string | undefined {
    switch (outcome.kind) {
        case "warmed":
            return `pi-syntax-guard warmed ${outcome.languages.length} grammars`;
        case "failed":
            return `pi-syntax-guard warm-up failed: ${outcome.message}`;
        case "skipped":
            return outcome.reason === "worker-unavailable"
                ? "pi-syntax-guard warm-up unavailable; edits stay unchecked until a grammar is cached"
                : undefined;
    }
}

function warmLanguagesFrom(config: GuardConfig, names: readonly string[]): KnownLanguage[] {
    const picked: KnownLanguage[] = [];
    for (const name of names) {
        if (config.languages.has(name)) {
            picked.push(name);
        }
    }
    return picked;
}

/**
 * Registers the syntax guard.
 *
 * @param pi Extension API from pi.
 * @param wiring Effect adapters; pi passes only `pi`, tests pass fakes.
 * @throws Never: configuration and native failures surface as notifications.
 */
export default function piSyntaxGuard(
    pi: ExtensionAPI,
    wiring: GuardWiring = defaultWiring(),
): void {
    let mode: GuardMode = { kind: "disabled" };
    let parser: ParserPort | undefined;
    let pack: PackFacade | undefined;
    let detectLanguage: (path: string) => string | null = () => null;
    const notified = new Set<string>();
    // Blocks are recorded by tool call id, so the renderer never guesses from result text.
    const blocks = createBlockViewRegistry();

    const getParser = (): ParserPort => {
        if (pack === undefined) {
            return unavailablePort;
        }
        parser ??= wiring.createParser(pack);
        return parser;
    };

    const readFilePort = async (path: AbsolutePath): Promise<string | undefined> => {
        try {
            return await readFile(path, "utf8");
        } catch {
            return undefined;
        }
    };

    const startWarm = (config: GuardConfig, ctx: ExtensionContext): void => {
        void wiring.warm(config.warmLanguages).then((outcome) => {
            const notice = warmNotice(outcome);
            if (notice !== undefined && ctx.hasUI) {
                ctx.ui.notify(notice, "info");
            }
        });
    };

    const reportUnavailable = (ctx: ExtensionContext, message: string): void => {
        if (!ctx.hasUI) {
            return;
        }
        ctx.ui.setStatus("syntax-guard", "syntax-guard: unavailable");
        ctx.ui.notify(`pi-syntax-guard is unavailable: ${message}`, "warning");
    };

    pi.on("session_start", async (_event, ctx) => {
        mode = { kind: "disabled" };
        parser = undefined;
        pack = undefined;
        detectLanguage = () => null;
        notified.clear();
        blocks.clear();

        try {
            pack = await wiring.loadPack();
        } catch (error) {
            reportUnavailable(ctx, error instanceof Error ? error.message : String(error));
            return;
        }

        const loaded = pack;
        detectLanguage = (path) => loaded.detectLanguageFromPath(path);
        const parsed = loadMode(wiring, ctx.cwd, loaded);
        mode = parsed.mode;

        if (ctx.hasUI) {
            ctx.ui.setStatus("syntax-guard", statusText(mode));
            for (const warning of parsed.warnings) {
                ctx.ui.notify(`pi-syntax-guard: ${warning}`, "warning");
            }
        }
        if (mode.kind === "active" && mode.config.autoWarm) {
            startWarm(mode.config, ctx);
        }
    });

    pi.on("tool_call", async (event, ctx) => {
        const decision = await decideToolCall(event, {
            cwd: ctx.cwd,
            mode,
            parser: getParser(),
            detectLanguage,
            readFile: readFilePort,
            saveFaultList,
            stageWrite,
        });

        switch (decision.kind) {
            case "block":
                blocks.record(event.toolCallId, decision.view);
                return { block: true, reason: decision.reason };
            case "allow-unchecked":
                if (ctx.hasUI && !notified.has(decision.reason)) {
                    notified.add(decision.reason);
                    ctx.ui.notify(
                        `pi-syntax-guard left this call unchecked: ${decision.reason}`,
                        "warning",
                    );
                }
                return undefined;
            case "allow":
                return undefined;
        }
    });

    pi.registerToolRenderer(createBlockRenderer(blocks));

    pi.registerCommand("syntax-guard", {
        description: "Show guard status or warm grammars",
        handler: async (args, ctx) => {
            const trimmed = args.trim();
            const [subcommand = "status", ...rest] =
                trimmed.length === 0 ? [] : trimmed.split(/\s+/u);
            if (mode.kind !== "active") {
                if (ctx.hasUI) {
                    ctx.ui.notify("pi-syntax-guard is disabled by settings", "info");
                }
                return;
            }
            const config = mode.config;

            if (subcommand === "warm") {
                const requested =
                    rest.length === 0 ? [...config.warmLanguages] : warmLanguagesFrom(config, rest);
                if (requested.length === 0) {
                    if (ctx.hasUI) {
                        ctx.ui.notify("pi-syntax-guard: nothing to warm", "warning");
                    }
                    return;
                }
                const outcome = await wiring.warm(requested);
                const notice = warmNotice(outcome) ?? "pi-syntax-guard: nothing to warm";
                if (ctx.hasUI) {
                    ctx.ui.notify(notice, outcome.kind === "failed" ? "warning" : "info");
                }
                return;
            }

            if (subcommand === "status") {
                if (!ctx.hasUI) {
                    return;
                }
                const cached = [...getParser().cachedLanguages()].sort();
                ctx.ui.notify(
                    [
                        `pi-syntax-guard: ${config.languages.names.length} languages`,
                        `checking: ${config.languages.names.join(", ")}`,
                        `cached grammars: ${cached.length === 0 ? "none" : cached.join(", ")}`,
                        `warming: ${config.warmLanguages.join(", ") || "none"}`,
                    ].join("\n"),
                    "info",
                );
                return;
            }

            if (ctx.hasUI) {
                ctx.ui.notify("usage: /syntax-guard [status|warm [language...]]", "warning");
            }
        },
    });
}
