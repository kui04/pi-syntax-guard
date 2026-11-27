import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import piSyntaxGuard from "../src/index.ts";

function createFakePi(): { pi: ExtensionAPI; handlers: Set<string> } {
    const handlers = new Set<string>();
    const pi = {
        on: (name: string) => {
            handlers.add(name);
            return () => undefined;
        },
    } as unknown as ExtensionAPI;
    return { pi, handlers };
}

describe("pi-syntax-guard", () => {
    it("registers a session_start handler", () => {
        const { pi, handlers } = createFakePi();

        piSyntaxGuard(pi);

        expect(handlers.has("session_start")).toBe(true);
    });
});
