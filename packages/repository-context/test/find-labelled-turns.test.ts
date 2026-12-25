import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

import { projectTaskQuery } from "@lervo/context";
import { sha256, type RepositoryKnowledgeRankerEntry } from "@lervo/repository-knowledge";
import { SEARCH_MAX_SOURCE_CHARACTERS } from "@lervo/search";

import {
  PRODUCT_DEFAULT_FIND_EVIDENCE_HASH,
  productDefaultRepositoryKnowledgeRanker,
} from "../src/index.js";

/**
 * ADR-0852 §8: the Find evidence's labelled turns as a ranking floor. `reviewed` holds the 24
 * blind-sampled calls with the 60 governing documents a reviewer named that were on `main` at
 * query time; `edited` holds the 9 turns that edited an existing canonical document after their
 * query. Each purpose is ranked, without preference, against this checkout's `docs/`.
 *
 * Measured on this checkout when the floor was set: 47 of 60 and 7 of 9 in the top 20, against
 * 33 and 7 before the phrase branch weighed rarity and length. The floors keep 2 and 1 of room
 * for documents that change later; a ranking change that takes the share below them fails.
 *
 * Limits: the corpus is `docs/` only, read whole, with each title taken from its first heading;
 * a document over the search source bound is left out, as the product's scan leaves it out.
 */
const REVIEWED_FLOOR = 45;
const EDITED_FLOOR = 6;
const TOP = 20;

const root = fileURLToPath(new URL("../../../", import.meta.url));
const fixtureBytes = readFileSync(new URL("./fixtures/find-labelled-turns.json", import.meta.url));
const fixture = JSON.parse(fixtureBytes.toString("utf8")) as Record<
  "reviewed" | "edited",
  { purpose: string; governing: string[] }[]
>;

function markdownFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return markdownFiles(path);
    return entry.name.endsWith(".md") ? [path] : [];
  });
}

function corpus(): RepositoryKnowledgeRankerEntry[] {
  return markdownFiles(resolve(root, "docs")).flatMap((file, index) => {
    const text = readFileSync(file, "utf8");
    if (text.length === 0 || text.length > SEARCH_MAX_SOURCE_CHARACTERS) return [];
    const path = relative(root, file).split("\\").join("/");
    return [
      {
        conceptId: `concept_${index}`,
        title: (/^# (.+)$/mu.exec(text)?.[1] ?? path).slice(0, 500),
        path,
        contentHash: sha256(text),
        labels: ["repository", "reviewed", "current"],
        text,
      },
    ];
  });
}

it("is the fixture the product-default qualification binds", () => {
  // The scoring-v4 build became the default on this fixture (ADR-0861); a changed fixture is a
  // new gate, so the qualification changes with it.
  expect(`sha256:${createHash("sha256").update(fixtureBytes).digest("hex")}`).toBe(
    PRODUCT_DEFAULT_FIND_EVIDENCE_HASH,
  );
});

it("keeps the Find evidence's governing documents in the top 20 of their turns' queries", async () => {
  const governing = [...fixture.reviewed, ...fixture.edited].flatMap((turn) => turn.governing);
  // A renamed or removed governing document changes the fixture, never silently its share.
  expect(governing.filter((path) => !existsSync(resolve(root, path)))).toEqual([]);

  const entries = corpus();
  const pathOf = new Map(entries.map((entry) => [entry.conceptId, entry.path]));
  const ranker = await productDefaultRepositoryKnowledgeRanker.prepare(entries);
  const found = (turns: (typeof fixture)["reviewed"]) =>
    turns.reduce((sum, turn) => {
      const query = projectTaskQuery({ intent: turn.purpose, continuation: "", targetPaths: [] });
      const top = new Set(
        ranker.rank({ query: query.query, limit: TOP }).map((hit) => pathOf.get(hit.conceptId)),
      );
      return sum + turn.governing.filter((path) => top.has(path)).length;
    }, 0);

  expect(fixture.reviewed.flatMap((turn) => turn.governing)).toHaveLength(60);
  expect(fixture.edited.flatMap((turn) => turn.governing)).toHaveLength(9);
  expect(found(fixture.reviewed)).toBeGreaterThanOrEqual(REVIEWED_FLOOR);
  expect(found(fixture.edited)).toBeGreaterThanOrEqual(EDITED_FLOOR);
}, 120_000);
