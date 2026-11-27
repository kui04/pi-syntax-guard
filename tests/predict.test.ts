import { describe, expect, it } from "vitest";
import { predictEditContent, toTextEdits } from "../src/predict.ts";

const unpredictable = { kind: "unpredictable", reason: "edits-unpredictable" };

describe("toTextEdits", () => {
    it("parses a well-formed edit list", () => {
        expect(toTextEdits([{ oldText: "a", newText: "b" }])).toEqual([
            { oldText: "a", newText: "b" },
        ]);
    });

    it("rejects a payload the guard cannot reason about", () => {
        for (const raw of [
            undefined,
            null,
            {},
            [],
            "not-a-list",
            [{ oldText: "a" }],
            [{ oldText: 1, newText: "b" }],
            [{ oldText: "a", newText: "b" }, null],
        ]) {
            expect(toTextEdits(raw)).toBeUndefined();
        }
    });
});

describe("predictEditContent", () => {
    const original = "const a = 1;\nconst b = 2;\n";

    it("replaces one block", () => {
        expect(
            predictEditContent(original, [{ oldText: "const a = 1;", newText: "const a = 42;" }]),
        ).toEqual({
            kind: "predicted",
            content: "const a = 42;\nconst b = 2;\n",
        });
    });

    it("applies several disjoint edits against the original", () => {
        expect(
            predictEditContent(original, [
                { oldText: "const b = 2;", newText: "const b = 3;" },
                { oldText: "const a = 1;", newText: "const a = 0;" },
            ]),
        ).toEqual({ kind: "predicted", content: "const a = 0;\nconst b = 3;\n" });
    });

    it("deletes text when newText is empty", () => {
        expect(predictEditContent(original, [{ oldText: "const b = 2;\n", newText: "" }])).toEqual({
            kind: "predicted",
            content: "const a = 1;\n",
        });
    });

    it("ignores a byte order mark when matching", () => {
        expect(
            predictEditContent("\uFEFFconst a = 1;\n", [
                { oldText: "const a = 1;", newText: "const a = 2;" },
            ]),
        ).toEqual({ kind: "predicted", content: "const a = 2;\n" });
    });

    it("matches CRLF content with an LF oldText and predicts LF", () => {
        expect(
            predictEditContent("const a = 1;\r\nconst b = 2;\r\n", [
                { oldText: "const a = 1;\nconst b = 2;", newText: "const a = 1;" },
            ]),
        ).toEqual({ kind: "predicted", content: "const a = 1;\n" });
    });

    it("is unpredictable when oldText is absent", () => {
        expect(predictEditContent(original, [{ oldText: "const c = 3;", newText: "x" }])).toEqual(
            unpredictable,
        );
    });

    it("is unpredictable when oldText matches twice", () => {
        expect(predictEditContent("x();\nx();\n", [{ oldText: "x();", newText: "y();" }])).toEqual(
            unpredictable,
        );
    });

    it("counts a trailing-whitespace variant as a second match", () => {
        expect(
            predictEditContent("const a = 1;\nconst a = 1;\t\n", [
                { oldText: "const a = 1;", newText: "const a = 2;" },
            ]),
        ).toEqual(unpredictable);
    });

    it("is unpredictable when edits overlap", () => {
        expect(
            predictEditContent("abcdef", [
                { oldText: "abc", newText: "x" },
                { oldText: "bcd", newText: "y" },
            ]),
        ).toEqual(unpredictable);
    });

    it("is unpredictable for an empty oldText", () => {
        expect(predictEditContent(original, [{ oldText: "", newText: "x" }])).toEqual(
            unpredictable,
        );
    });

    it("is unpredictable when the edit changes nothing", () => {
        expect(
            predictEditContent(original, [{ oldText: "const a = 1;", newText: "const a = 1;" }]),
        ).toEqual(unpredictable);
    });

    it("is unpredictable when only a fuzzy match exists", () => {
        expect(
            predictEditContent("const s = \u2018hi\u2019;\n", [
                { oldText: "const s = 'hi';", newText: "const s = 'bye';" },
            ]),
        ).toEqual(unpredictable);
    });
});
