import type { KeyedPreparationProjection } from "@lervo/repository-knowledge";
import { SEARCH_MAX_SOURCE_CHARACTERS } from "@lervo/search";
import { describe, expect, it } from "vitest";

import { productDefaultRepositoryKnowledgeRanker } from "../src/index.js";

describe("product-default repository knowledge ranker", () => {
  it("uses the qualified lexical-v2 adapter for fuzzy knowledge retrieval", () => {
    const ranker = productDefaultRepositoryKnowledgeRanker.prepare([
      {
        conceptId: "concept_replica",
        title: "Repository replica readiness",
        path: "docs/replica-readiness.md",
        contentHash: `sha256:${"a".repeat(64)}`,
        labels: ["current"],
        text: "Exact replica reconciliation contract.",
      },
      {
        conceptId: "concept_unrelated",
        title: "Writing policy",
        path: "docs/writing.md",
        contentHash: `sha256:${"b".repeat(64)}`,
        labels: ["current"],
        text: "Human publication language.",
      },
    ]);
    expect(ranker).not.toBeInstanceOf(Promise);
    const prepared = ranker as Exclude<typeof ranker, Promise<unknown>>;
    expect(prepared.rank({ query: "repositry readiness", limit: 5 })).toEqual([
      expect.objectContaining({ conceptId: "concept_replica" }),
    ]);
    expect(prepared.engine).toEqual({ id: "lexical", version: 2 });
  });

  describe("a document outside one search source's bounds", () => {
    const entry = (conceptId: string, text: string, title = conceptId) => ({
      conceptId,
      title,
      path: `docs/${conceptId}.md`,
      contentHash: `sha256:${"c".repeat(64)}`,
      labels: ["current"],
      text,
      projectionKey: conceptId,
    });
    const prepare = async (
      entries: ReturnType<typeof entry>[],
      previousProjection: KeyedPreparationProjection | null = null,
    ) => productDefaultRepositoryKnowledgeRanker.prepare(entries, { previousProjection });
    const filler = "ordinary words about nothing\n";
    const section = (heading: string, characters: number) =>
      `# ${heading}\n${filler.repeat(Math.ceil(characters / filler.length))}`;
    const long = `${section("First", SEARCH_MAX_SOURCE_CHARACTERS)}${section("Zebra crossing", SEARCH_MAX_SOURCE_CHARACTERS)}# Last\nquokka habitat\n`;

    it("finds a long document by any of its sections, once", async () => {
      const ranker = await prepare([entry("long", long), entry("short", "Other text.")]);
      for (const query of ["zebra crossing", "quokka habitat", "ordinary words"])
        expect(ranker.rank({ query, limit: 5 }).map((hit) => hit.conceptId)).toEqual(["long"]);
    });

    it("withholds every part of an excluded document", async () => {
      const ranker = await prepare([entry("long", long), entry("short", "ordinary text")]);
      expect(
        ranker
          .rank({ query: "ordinary", limit: 5, exclude: new Set(["long"]) })
          .map((hit) => hit.conceptId),
      ).toEqual(["short"]);
    });

    it("keeps a full page when one document's parts rank several times", async () => {
      const repeated = "ordinary ordinary ordinary\n".repeat(20_000);
      const ranker = await prepare([entry("long", repeated), entry("short", "ordinary text")]);
      const page = ranker.rank({ query: "ordinary", limit: 2 }).map((hit) => hit.conceptId);
      expect(page.sort()).toEqual(["long", "short"]);
      expect(ranker.rank({ query: "ordinary", limit: 1 })).toHaveLength(1);
    });

    it("answers the same from a reused projection", async () => {
      const entries = [entry("long", long), entry("short", "Other text.")];
      const first = await prepare(entries);
      const again = await prepare(entries, first.preparationProjection!);
      const input = { query: "quokka habitat", limit: 5 };
      expect(again.rank(input)).toEqual(first.rank(input));
      expect(again.preparationProjection).toBeUndefined();
    });

    it("cuts a line without breaks between characters", async () => {
      const ranker = await prepare([
        entry("emoji", `a${"\u{1f600}".repeat(SEARCH_MAX_SOURCE_CHARACTERS)} quokka`),
      ]);
      expect(ranker.rank({ query: "quokka", limit: 5 })).toHaveLength(1);
    });

    it("searches a document that holds control characters or an overlong title", async () => {
      const ranker = await prepare([
        entry("control", "terminal\u0007quokka\u001b log", "A\ttitle\u0007"),
        entry("titled", "wombat burrow", "word ".repeat(200)),
      ]);
      expect(ranker.rank({ query: "quokka", limit: 5 })[0]?.conceptId).toBe("control");
      expect(ranker.rank({ query: "wombat", limit: 5 })[0]?.conceptId).toBe("titled");
    });
  });
});
