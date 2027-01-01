import { expect, it } from "vitest";
import type { DocumentNormalizationCandidateItem } from "@lervo/repository-knowledge";

import { normalizationWordingContract } from "../src/normalization-wording-contract.js";

const item = (name: string, content: string) =>
  ({
    operationId: `op_${name}`,
    sourcePath: `docs/${name}.md`,
    outputs: [{ path: `docs/${name}.md`, content }],
  }) as unknown as DocumentNormalizationCandidateItem;

const sources = new Map([
  ["docs/a.md", "The exact command is required."],
  ["docs/b.md", "The host keeps every record."],
  ["docs/c.md", "Edits made by hand stay."],
]);
const contract = () =>
  normalizationWordingContract(
    [
      item("a", "The command is required."),
      item("b", "Every record the host keeps."),
      item("c", "Edits stay."),
    ],
    sources,
  )!;
const answer = (passage: string, difference: string | null) => ({
  passage,
  now: "The words of this edition.",
  difference,
});

it("asks about the documents that dropped words and shows only those", () => {
  const { passages, view } = contract();
  expect(passages).toBe(2);
  expect(view).toEqual({
    documents: [
      {
        edition: "The command is required.",
        passages: [{ passage: "p1", text: "The ⟦exact⟧ command is required." }],
      },
      {
        edition: "Edits stay.",
        passages: [{ passage: "p2", text: "Edits ⟦made by hand⟧ stay." }],
      },
    ],
  });
});

it("has nothing to ask when no rewrite dropped a word", () => {
  expect(
    normalizationWordingContract([item("b", "Every record the host keeps.")], sources),
  ).toBeNull();
});

it("gives each difference to the document its passage came from", () => {
  const { parse } = contract();
  expect(
    parse({ passages: [answer("p2", "Who made the edits is unsaid."), answer("p1", null)] }),
  ).toEqual([
    {
      operationId: "op_c",
      passage: "Edits ⟦made by hand⟧ stay.",
      difference: "Who made the edits is unsaid.",
    },
  ]);
});

it.each([
  ["a passage left out", { passages: [answer("p1", null)] }],
  ["a passage answered twice", { passages: [answer("p1", null), answer("p1", null)] }],
  ["an unknown passage", { passages: [answer("p1", null), answer("p9", null)] }],
  ["no difference field", { passages: [answer("p1", null), { passage: "p2", now: null }] }],
  ["no list", { decisions: [] }],
])("refuses an answer with %s", (_name, value) => {
  expect(() => contract().parse(value)).toThrow(
    expect.objectContaining({ code: "knowledge_semantic_review_invalid" }),
  );
});
