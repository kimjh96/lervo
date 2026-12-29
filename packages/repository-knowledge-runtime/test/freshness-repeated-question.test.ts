import { rm } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";

import { listFreshnessCandidates } from "../src/freshness-state-store.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";

vi.setConfig({ testTimeout: 120_000 });

const fixtures: FreshnessFixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const DOCUMENT = "docs/specs/overview.md";
const LINKED = "docs/specs/linked.md";
const REASON = "The linked document now says the limit is 2, and the document does not.";
/** The changed line sits far below the first lines, which an excerpt from the top never shows. */
const linked = (limit: number, paragraphs = 40) =>
  `# Linked\n${Array.from({ length: paragraphs }, (_, line) => `\nParagraph ${line}.\n`).join("")}\nThe limit is ${limit}.\n`;

/** A summary document asked about because a summary document it links changed. */
async function askedAboutItsLink(reviews: Array<"agree" | "disagree">) {
  const f = await freshnessFixture(5);
  fixtures.push(f);
  await f.write(LINKED, linked(1));
  await f.write(DOCUMENT, "# Overview\n\nSee [the limits](linked.md).\n");
  await f.commit("add the documents");
  await f.write(LINKED, linked(2));
  await f.commit("change the linked document");
  await f.queueSuspicion(DOCUMENT, LINKED, null, 3, "linked_summary_changed");
  await f.plan({
    [DOCUMENT]: {
      operation: "no_change_needed",
      assessmentSequence: reviews,
      assessmentExplanation: REASON,
    },
  });
  return f;
}

const callsOf = async (f: FreshnessFixture, task: string) =>
  (await f.providerCalls()).filter((call) => call.task === task);

describe("what a question about a document carries (ADR-1119)", () => {
  it("shows the change of the linked document that raised the question", async () => {
    const f = await askedAboutItsLink(["agree"]);
    await f.cycle();
    await f.cycle();
    const [asked] = await callsOf(f, "document_freshness_candidate");
    expect(asked!.paths).toEqual([LINKED]);
    expect(asked!.diffs![0]!.diff).toContain("-The limit is 1.\n+The limit is 2.");
    const [review] = await callsOf(f, "document_freshness_assessment_review");
    expect(review!.diffs).toEqual(asked!.diffs);
  });

  it("hands the reviewer's reason to the next answer, and not to the next review", async () => {
    const f = await askedAboutItsLink(["disagree", "agree"]);
    for (let cycle = 0; cycle < 5; cycle += 1) await f.cycle();
    const rejected = (await listFreshnessCandidates(f.root)).filter(
      (candidate) => candidate.state === "rejected",
    );
    expect(rejected).toMatchObject([
      { reviewDisagreement: REASON, rejection: { reasonCode: "cross_check_disagreement" } },
    ]);
    const questions = await callsOf(f, "document_freshness_candidate");
    expect(questions.map((call) => [call.regeneration, call.regenerationReasons])).toEqual([
      [null, []],
      ["cross_check_disagreement", [REASON]],
    ]);
    const reviews = await callsOf(f, "document_freshness_assessment_review");
    expect(reviews.map((call) => [call.regeneration, call.regenerationReasons])).toEqual([
      [null, []],
      [null, []],
    ]);
    // The reason is prose about a document, so it stays out of the events.
    expect(JSON.stringify(f.events.list({ limit: 1_000 }))).not.toContain(REASON);
  });

  it.each(["linked_summary_changed", "path_changed"] as const)(
    "asks about a %s whose diff is far over one request, a piece on each page, and settles it",
    async (reason) => {
      const f = await freshnessFixture(5);
      fixtures.push(f);
      const long = (limit: number) =>
        linked(limit, 280).replaceAll("Paragraph", `In release ${limit} this long paragraph says`);
      await f.write(LINKED, long(1));
      await f.write(DOCUMENT, "# Overview\n\nSee [the limits](linked.md).\n");
      await f.commit("add the documents");
      await f.write(LINKED, long(2));
      await f.commit("rewrite the linked document");
      await f.queueSuspicion(DOCUMENT, LINKED, null, 3, reason);
      await f.plan({ [DOCUMENT]: { operation: "no_change_needed" } });
      for (let cycle = 0; cycle < 4; cycle += 1) await f.cycle();
      const pages = await callsOf(f, "document_freshness_candidate");
      expect(pages.length).toBeGreaterThan(1);
      expect(pages.map((call) => call.diffs![0]!.diffPart)).toEqual(
        pages.map((_, index) => ({ number: index + 1, count: pages.length })),
      );
      const [candidate] = await listFreshnessCandidates(f.root);
      expect(candidate).toMatchObject({ state: "verified", operation: "no_change_needed" });
    },
  );

  it("keeps no disagreement for an answer the review accepted", async () => {
    const f = await askedAboutItsLink(["agree"]);
    await f.cycle();
    await f.cycle();
    const [candidate] = await listFreshnessCandidates(f.root);
    expect(candidate!.state).toBe("verified");
    expect(candidate).not.toHaveProperty("reviewDisagreement");
  });
});
