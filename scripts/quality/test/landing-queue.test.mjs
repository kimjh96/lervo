import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, it } from "vitest";

import { checklistItems, checklistPath, reviewProblems } from "../lib/ade-review.mjs";
import { landingBody, landingMembers, landingTitle } from "../lib/landing-pull-request.mjs";
import {
  LANDING_SIZE,
  OPENING_WINDOW_MS,
  landingBranch,
  limitAfterFailure,
  nextBatch,
  parseRequest,
  requestDescription,
} from "../lib/landing-queue.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const review = `pli_${"a".repeat(24)}`;
const requests = (count, extra = () => ({})) =>
  Array.from({ length: count }, (_, index) => ({ number: 100 + index, ...extra(index) }));
const numbers = (batch) => batch.map(({ number }) => number);

describe("a request to land", () => {
  it("reads back what it wrote, in either case GitHub writes a state", () => {
    for (const state of ["pending", "PENDING"]) {
      const read = (request) => parseRequest({ state, description: requestDescription(request) });
      assert.deepEqual(read({ review }), { review });
      assert.deepEqual(read({ review, limit: 5 }), { review, limit: 5 });
      assert.deepEqual(read({ review, awaitsMain: 1001 }), { review, awaitsMain: 1001 });
      const both = { review, limit: 5, awaitsMain: 1001 };
      assert.deepEqual(read(both), both);
    }
  });

  it("is none once the head left the queue, or when someone else's text is there", () => {
    assert.equal(parseRequest(null), null);
    assert.equal(
      parseRequest({ state: "failure", description: requestDescription({ review }) }),
      null,
    );
    for (const description of [null, "requested", "requested review=pli_1", `x ${review}`])
      assert.equal(parseRequest({ state: "pending", description }), null);
  });
});

describe("the next landing", () => {
  it("joins the lowest numbers, up to the size", () => {
    assert.deepEqual(
      numbers(nextBatch(requests(LANDING_SIZE + 3).reverse())),
      numbers(requests(LANDING_SIZE)),
    );
    assert.deepEqual(nextBatch([]), []);
  });

  it("never joins a head with more others than its limit", () => {
    const limited = requests(6, (index) => (index < 4 ? { limit: 2 } : {}));
    assert.deepEqual(numbers(nextBatch(limited)), [100, 101]);
    // A lone head behind heads without a limit waits for its own turn and does not shrink theirs.
    const lone = requests(4, (index) => (index === 2 ? { limit: 1 } : {}));
    assert.deepEqual(numbers(nextBatch(lone)), [100, 101, 103]);
  });

  it("has one branch name for all who read the same queue, main, and window", () => {
    const batch = [
      { number: 7, head: "a" },
      { number: 9, head: "b" },
    ];
    const named = (values) => landingBranch({ batch, main: "m", now: 0, ...values });
    assert.match(named(), /^landing\/7-[0-9a-f]{12}$/u);
    assert.equal(named({ now: OPENING_WINDOW_MS - 1 }), named());
    for (const other of [{ now: OPENING_WINDOW_MS }, { main: "n" }, { batch: batch.slice(0, 1) }])
      assert.notEqual(named(other), named());
  });

  it("halves down to one", () => {
    assert.deepEqual([10, 5, 3, 2, 1].map(limitAfterFailure), [5, 2, 1, 1, 1]);
  });
});

describe("a landing's pull request", async () => {
  const template = await readFile(
    resolve(repositoryRoot, ".github/PULL_REQUEST_TEMPLATE.md"),
    "utf8",
  );
  const members = [
    { number: 12, head: "1".repeat(40), review, title: "fix: a --> b" },
    { number: 15, head: "2".repeat(40), review, title: "feat: c" },
  ];
  const body = landingBody({
    template,
    members,
    leftOut: [{ number: 14 }],
    main: "3".repeat(40),
  });

  it("answers every section of the repository's template", () => {
    const headings = (text) => [...text.matchAll(/^## .+$/gmu)].map(([line]) => line);
    assert.deepEqual(headings(body), headings(template));
    const filled = body.split(/^## /mu).slice(1);
    for (const section of filled)
      assert.notEqual(section.split("\n").slice(1).join("").trim(), "", section);
    assert.match(
      body,
      /conflict with a head above or with `main`, or because Git could not tell: #14\. The next landing tells which\./u,
    );
  });

  it("passes the ADE review check when a joined change touches the interface", async () => {
    const items = checklistItems(await readFile(resolve(repositoryRoot, checklistPath), "utf8"));
    assert.ok(items.length > 0);
    assert.deepEqual(reviewProblems({ body, items, required: true }), []);
  });

  it("carries the joined heads for the next driver", () => {
    assert.deepEqual(
      landingMembers(body),
      members.map(({ number, head }) => ({ number, head, review })),
    );
    for (const other of [null, "", "<!-- lervo-landing: [nothing] -->"])
      assert.equal(landingMembers(other), null);
  });

  it("names how many land", () => {
    assert.equal(landingTitle(members), "chore: land 2 approved pull requests together");
    assert.match(landingTitle(members.slice(1)), /pull request 15 on current main/u);
  });
});
