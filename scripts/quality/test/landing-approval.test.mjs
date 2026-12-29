import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { approvalReader, approvalRefusal } from "../lib/landing-approval.mjs";

const head = "2".repeat(40);
const review = `pli_${"c".repeat(24)}`;
const other = `pli_${"d".repeat(24)}`;

/** What the CLI prints for an approved head, with `changes`. */
const answer = (changes = {}) =>
  JSON.stringify({
    schemaVersion: 1,
    commit: head,
    approved: true,
    makers: ["agt_1"],
    works: [other],
    approvals: [{ itemId: review }, { itemId: other }],
    problems: [],
    ...changes,
  });
/** A run of the CLI that failed, with what it left on its standard output. */
const failed = (stdout) => () => {
  throw Object.assign(new Error("Command failed: lervo work approved"), { status: 1, stdout });
};
const refusal = (run, named = review, log = assert.fail) =>
  approvalRefusal({ readApproval: approvalReader(run), head, review: named, log });

describe("whether a head that asks to land is approved (ADR-1047)", () => {
  it("asks the installed CLI about this exact head, and takes any record that approves it", () => {
    const asked = [];
    const run = (args) => {
      asked.push(args);
      return answer();
    };
    assert.equal(refusal(run), null);
    assert.equal(refusal(run, other), null);
    assert.deepEqual(asked[0], ["work", "approved", "--commit", head, "--json"]);
  });

  it("refuses a head without a standing approval, also when an approval is beside a problem", () => {
    for (const approvals of [[], [{ itemId: review }]]) {
      const { code, exitCode, text } = refusal(() => answer({ approved: false, approvals }));
      assert.deepEqual([code, exitCode], ["landing_not_approved", 2]);
      assert.ok(text.includes(`lervo work approved --commit ${head}`), text);
    }
  });

  it("says what the records leave unknown about a head it takes", () => {
    for (const [changes, codes] of [
      [{ makers: null }, ["landing_maker_unknown"]],
      [{ works: [] }, ["landing_work_unknown"]],
      [{ makers: null, works: [] }, ["landing_maker_unknown", "landing_work_unknown"]],
      // A field that is not there is not known either.
      [{ makers: undefined }, ["landing_maker_unknown"]],
    ]) {
      const lines = [];
      const log = (line) => lines.push(line);
      assert.equal(
        refusal(() => answer(changes), review, log),
        null,
      );
      assert.deepEqual(
        lines.map((line) => line.split(":")[0]),
        codes,
      );
      assert.ok(lines.every((line) => line.includes(head)));
    }
  });

  it("refuses a record that is not the one that approved it, and names those that are", () => {
    const work = `pli_${"e".repeat(24)}`;
    const { code, text } = refusal(() => answer(), work);
    assert.equal(code, "landing_review_mismatch");
    assert.ok(text.includes(`${review}, ${other}`), text);
  });

  it.each([
    [
      "an older CLI",
      failed(JSON.stringify({ status: "failed", error: { code: "work_usage", message: "No." } })),
      "work_usage: No.",
    ],
    ["a CLI that is not there", failed(undefined), "Command failed"],
    ["an error without an envelope", failed("null"), "Command failed"],
    ["an answer that is no JSON", () => "approved", "does not name this commit"],
    [
      "an answer about another commit",
      () => answer({ commit: "3".repeat(40) }),
      "does not name this commit",
    ],
    ["an answer without a verdict", () => answer({ approved: undefined }), "does not name"],
    ["an approval without its records", () => answer({ approvals: undefined }), "does not name"],
  ])("never takes %s for an answer", (_, run, cause) => {
    const { code, exitCode, text } = refusal(run);
    assert.deepEqual([code, exitCode], ["landing_approval_unread", 2]);
    assert.ok(text.includes(cause), text);
  });
});
