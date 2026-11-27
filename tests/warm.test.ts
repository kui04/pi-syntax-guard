import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createAllowlist } from "../src/languages.ts";
import { warmLanguages, warmWorkerPath, type WarmWorker } from "../src/warm.ts";
import type { KnownLanguage } from "../src/types.ts";

const typescript = createAllowlist(["typescript"], () => true).allowlist.names[0];
if (typescript === undefined) {
    throw new Error("the pack does not know typescript");
}
const language: KnownLanguage = typescript;

interface FakeWorker extends WarmWorker {
    emitMessage(value: unknown): void;
    emitError(error: Error): void;
    emitExit(code: number): void;
    readonly terminated: boolean;
}

function fakeWorker(): FakeWorker {
    const messageHandlers: ((value: unknown) => void)[] = [];
    const errorHandlers: ((error: Error) => void)[] = [];
    const exitHandlers: ((code: number) => void)[] = [];
    let terminated = false;

    return {
        get terminated() {
            return terminated;
        },
        on: (event: "message" | "error" | "exit", handler: never) => {
            if (event === "message") {
                messageHandlers.push(handler);
            } else if (event === "error") {
                errorHandlers.push(handler);
            } else {
                exitHandlers.push(handler);
            }
        },
        terminate: () => {
            terminated = true;
            return undefined;
        },
        emitMessage: (value) => {
            for (const handler of messageHandlers) {
                handler(value);
            }
        },
        emitError: (error) => {
            for (const handler of errorHandlers) {
                handler(error);
            }
        },
        emitExit: (code) => {
            for (const handler of exitHandlers) {
                handler(code);
            }
        },
    };
}

describe("warmLanguages", () => {
    it("does nothing for an empty list", async () => {
        let spawned = 0;
        const outcome = await warmLanguages([], () => {
            spawned += 1;
            return fakeWorker();
        });

        expect(outcome).toEqual({ kind: "skipped", reason: "no-languages" });
        expect(spawned).toBe(0);
    });

    it("reports an unavailable worker instead of throwing", async () => {
        const outcome = await warmLanguages([language], () => {
            throw new Error("worker_threads disabled");
        });

        expect(outcome).toEqual({ kind: "skipped", reason: "worker-unavailable" });
    });

    it("reports what the worker warmed", async () => {
        const worker = fakeWorker();
        const pending = warmLanguages([language], () => worker);

        worker.emitMessage({ ok: true, languages: ["typescript"] });

        expect(await pending).toEqual({ kind: "warmed", languages: ["typescript"] });
        expect(worker.terminated).toBe(true);
    });

    it("reports a worker failure message", async () => {
        const worker = fakeWorker();
        const pending = warmLanguages([language], () => worker);

        worker.emitMessage({ ok: false, message: "download failed" });

        expect(await pending).toEqual({ kind: "failed", message: "download failed" });
    });

    it("reports an unexpected worker message", async () => {
        const worker = fakeWorker();
        const pending = warmLanguages([language], () => worker);

        worker.emitMessage("not an object");

        expect(await pending).toEqual({
            kind: "failed",
            message: "worker sent an unexpected message",
        });
    });

    it("reports a thrown worker error", async () => {
        const worker = fakeWorker();
        const pending = warmLanguages([language], () => worker);

        worker.emitError(new Error("native module failed"));

        expect(await pending).toEqual({ kind: "failed", message: "native module failed" });
    });

    it("reports an early exit", async () => {
        const worker = fakeWorker();
        const pending = warmLanguages([language], () => worker);

        worker.emitExit(1);

        expect(await pending).toEqual({ kind: "failed", message: "worker exited with code 1" });
    });

    it("settles once, so a late exit cannot change the result", async () => {
        const worker = fakeWorker();
        const pending = warmLanguages([language], () => worker);

        worker.emitMessage({ ok: true, languages: ["typescript"] });
        worker.emitExit(1);

        expect(await pending).toEqual({ kind: "warmed", languages: ["typescript"] });
    });
});

describe("warmWorkerPath", () => {
    it("points at a file that ships with the package", () => {
        expect(existsSync(warmWorkerPath())).toBe(true);
    });
});
