import { readFile, stat } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { MIN_STAGED_BYTES, stageWrite } from "../src/staged-write.ts";
import { asAbsolutePath } from "../src/paths.ts";

const path = asAbsolutePath("/repo", "src/a.ts");

describe("stageWrite", () => {
    it("saves the blocked content next to a copy of its base name", async () => {
        const content = `const a = ;\n${"// filler\n".repeat(MIN_STAGED_BYTES / 10)}`;

        const staged = await stageWrite(path, content);

        expect(staged).toBeDefined();
        if (staged === undefined) {
            throw new Error("expected a staged copy");
        }
        expect(staged.path.endsWith("/a.ts")).toBe(true);
        expect(await readFile(staged.path, "utf8")).toBe(content);
    });

    it("keeps the file readable only by its owner", async () => {
        const staged = await stageWrite(path, "x".repeat(MIN_STAGED_BYTES));

        if (staged === undefined) {
            throw new Error("expected a staged copy");
        }
        const mode = (await stat(staged.path)).mode & 0o777;
        expect(mode).toBe(0o600);
    });

    it("stages nothing for a write the model can simply fix", async () => {
        expect(await stageWrite(path, "const a = ;\n")).toBeUndefined();
    });

    it("gives every blocked write its own directory", async () => {
        const content = "x".repeat(MIN_STAGED_BYTES);

        const first = await stageWrite(path, content);
        const second = await stageWrite(path, content);

        expect(first?.path).not.toBe(second?.path);
    });
});
