import { isAbsolute } from "node:path";
import { describe, expect, it } from "vitest";
import {
    formatBlockedCall,
    MAX_INLINE_FAULTS,
    PARTIAL_FAULTS_NOTE,
    serializeFaultLines,
    spillFaults,
    toFaultSummary,
    toRelativePath,
} from "../src/block-view.ts";
import { asAbsolutePath } from "../src/paths.ts";
import type {
    FaultListSave,
    FaultReport,
    FaultSpill,
    SyntaxFault,
    SyntaxFaults,
} from "../src/types.ts";

function faultsOf(count: number): SyntaxFaults {
    const all: SyntaxFault[] = Array.from({ length: count }, (_, index) => ({
        position: { line: index + 1, column: 5 },
        detail: `fault ${index + 1}`,
    }));
    const [first, ...rest] = all;
    if (first === undefined) {
        throw new Error("a fault list must not be empty");
    }
    return [first, ...rest];
}

function report(count: number, kind: FaultReport["kind"] = "complete"): FaultReport {
    return { kind, faults: faultsOf(count) };
}

const cwd = "/repo";
const path = asAbsolutePath(cwd, "src/a.ts");
const inline: FaultSpill = { kind: "inline" };
const saved: FaultSpill = { kind: "saved", path: "/tmp/pi-syntax-guard-abc.txt" };

describe("toRelativePath", () => {
    it("shortens a file under the session cwd", () => {
        expect(toRelativePath(cwd, path)).toBe("src/a.ts");
    });

    it("keeps a file outside the session cwd relative", () => {
        const outside = toRelativePath(cwd, asAbsolutePath(cwd, "../other/src/a.ts"));

        expect(isAbsolute(outside)).toBe(false);
        expect(outside).toBe("../other/src/a.ts");
    });

    it("names the file when the cwd itself is the target", () => {
        expect(toRelativePath("/repo", asAbsolutePath("/repo", "."))).toBe("repo");
    });
});

describe("toFaultSummary", () => {
    it("carries the file, the faults, and the completeness", () => {
        const summary = toFaultSummary(cwd, path, report(2));

        expect(summary.path).toBe("src/a.ts");
        expect(summary.completeness).toBe("complete");
        expect(summary.faults).toHaveLength(2);
    });

    it("keeps a report that stopped early marked as partial", () => {
        expect(toFaultSummary(cwd, path, report(3, "partial")).completeness).toBe("partial");
    });
});

describe("formatBlockedCall", () => {
    it("names the file, the line, and the column", () => {
        const summary = toFaultSummary(cwd, path, {
            kind: "complete",
            faults: [{ position: { line: 12, column: 5 }, detail: 'missing "}"' }],
        });

        expect(formatBlockedCall(summary, inline)).toBe('src/a.ts:12:5  missing "}"');
    });

    it("never mentions the absolute path", () => {
        const summary = toFaultSummary(cwd, path, report(1));

        expect(formatBlockedCall(summary, inline)).not.toContain("/repo/");
    });

    it("inlines every fault that fits", () => {
        const summary = toFaultSummary(cwd, path, report(MAX_INLINE_FAULTS));

        const reason = formatBlockedCall(summary, inline);

        expect(reason.split("\n")).toHaveLength(MAX_INLINE_FAULTS);
        expect(reason).toContain("fault 1");
        expect(reason).toContain(`fault ${MAX_INLINE_FAULTS}`);
        expect(reason).not.toContain("Full list");
    });

    it("points at the file once the list overflows", () => {
        const summary = toFaultSummary(cwd, path, report(MAX_INLINE_FAULTS + 5));

        const lines = formatBlockedCall(summary, saved).split("\n");

        expect(lines).toHaveLength(MAX_INLINE_FAULTS + 1);
        expect(lines.at(-1)).toBe(
            `[Showing ${MAX_INLINE_FAULTS} of ${MAX_INLINE_FAULTS + 5}. Full list: /tmp/pi-syntax-guard-abc.txt]`,
        );
    });

    it("says so when the overflow list could not be saved", () => {
        const summary = toFaultSummary(cwd, path, report(MAX_INLINE_FAULTS + 5));

        const lines = formatBlockedCall(summary, {
            kind: "failed",
            error: "ENOSPC",
        }).split("\n");

        expect(lines.at(-1)).toContain("Could not save the full list: ENOSPC");
    });

    it("keeps the partial note after the overflow line", () => {
        const summary = toFaultSummary(cwd, path, report(MAX_INLINE_FAULTS + 2, "partial"));

        const lines = formatBlockedCall(summary, saved).split("\n");

        expect(lines.at(-2)).toContain("Full list:");
        expect(lines.at(-1)).toBe(PARTIAL_FAULTS_NOTE);
    });
});

describe("serializeFaultLines", () => {
    it("writes every fault for the file, one per line", () => {
        const summary = toFaultSummary(cwd, path, report(MAX_INLINE_FAULTS + 7));

        const lines = serializeFaultLines(summary).split("\n");

        expect(lines).toHaveLength(MAX_INLINE_FAULTS + 7);
        expect(lines.at(-1)).toBe(
            `src/a.ts:${MAX_INLINE_FAULTS + 7}:5  fault ${MAX_INLINE_FAULTS + 7}`,
        );
    });
});

describe("spillFaults", () => {
    const saves: string[] = [];
    const save = (content: string): Promise<FaultListSave> => {
        saves.push(content);
        return Promise.resolve({ kind: "saved", path: "/tmp/pi-syntax-guard-abc.txt" });
    };

    it("keeps a short list inline without touching the disk", async () => {
        saves.length = 0;

        const spill = await spillFaults(toFaultSummary(cwd, path, report(2)), save);

        expect(spill).toEqual({ kind: "inline" });
        expect(saves).toEqual([]);
    });

    it("saves a long list and reports the path", async () => {
        saves.length = 0;
        const summary = toFaultSummary(cwd, path, report(MAX_INLINE_FAULTS + 1));

        const spill = await spillFaults(summary, save);

        expect(spill).toEqual({ kind: "saved", path: "/tmp/pi-syntax-guard-abc.txt" });
        expect(saves).toHaveLength(1);
        expect(saves[0]?.split("\n")).toHaveLength(MAX_INLINE_FAULTS + 1);
    });

    it("reports a failed save instead of losing the list silently", async () => {
        const spill = await spillFaults(
            toFaultSummary(cwd, path, report(MAX_INLINE_FAULTS + 1)),
            () => Promise.resolve({ kind: "failed", error: "ENOSPC" }),
        );

        expect(spill).toEqual({ kind: "failed", error: "ENOSPC" });
    });
});
