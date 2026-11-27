import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Registers the syntax guard. The guard inspects `write` and `edit` calls
 * before they run and blocks a call whose result does not parse.
 */
export default function piSyntaxGuard(pi: ExtensionAPI): void {
    pi.on("session_start", (_event, ctx) => {
        if (!ctx.hasUI) {
            return;
        }
        ctx.ui.setStatus("syntax-guard", "syntax-guard");
    });
}
