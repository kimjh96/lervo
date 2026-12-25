import { documentIdForPath, evidencePassages } from "@lervo/context";
import { sha256 } from "@lervo/repository-knowledge";
import { expect, it } from "vitest";

import { rankEvidencePassages } from "../src/evidence-passage-ranking.js";

function document(path: string, text: string) {
  const bytes = Buffer.from(text);
  const contentHash = sha256(bytes);
  return {
    sourceId: documentIdForPath(path),
    path,
    contentHash,
    passages: evidencePassages({ bytes, expectedHash: contentHash }).passages,
  };
}

const ranked = (query: string, ...documents: ReturnType<typeof document>[]) =>
  rankEvidencePassages([query], documents).map(({ document: { path }, passage }) => [
    path,
    passage.text,
  ]);

it("ranks a passage by its own words, wherever its document stands", () => {
  const [best] = ranked(
    "lease renewal deadline",
    document("first.md", "# Scheduling\n\nA lease exists.\n\nUnrelated words.\n"),
    document("second.md", "# Other\n\nNothing here.\n\nThe lease renewal deadline is ten.\n"),
  );
  expect(best).toEqual(["second.md", "The lease renewal deadline is ten."]);
});

it("finds a passage by the heading it stands under", () => {
  expect(ranked("quarantine", document("a.md", "# A\n\nOne.\n\n## Quarantine\n\nTwo.\n"))).toEqual([
    ["a.md", "Two."],
  ]);
});

it("ranks a passage that holds a character the search corpus refuses, and shows it unchanged", () => {
  expect(ranked("lease", document("a.md", "# A\n\nThe\u0007lease.\n"))).toEqual([
    ["a.md", "The\u0007lease."],
  ]);
});

it("ranks nothing when no passage shares a word with the query", () => {
  expect(ranked("quarantine", document("a.md", "# A\n\nOne.\n"))).toEqual([]);
});
