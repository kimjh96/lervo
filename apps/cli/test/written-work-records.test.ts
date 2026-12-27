// ADR-1020: how the records that hold breaks left for later are read from a real ledger.
import { describe, expect, it } from "vitest";

import { runWorkCommand } from "../src/work-command.js";
import { holdingRecords } from "../src/written-work-records.js";
import { caller, io, repository, useSessionFixture } from "./agent-session-fixture.js";

useSessionFixture();
const ABSENT = `pli_${"9".repeat(24)}`;

describe("holdingRecords", () => {
  it("tells an open record, a closed one, and one the ledger does not hold apart", async () => {
    const { root, juno, commit } = await repository(22);
    const work = async (...args: string[]) => {
      const session = io(root);
      const code = await runWorkCommand([...args, "--json"], session.value, caller(juno));
      expect(code, [...session.stdout, ...session.stderr].join("")).toBe(0);
      return (JSON.parse(session.stdout.join("")) as { record: { itemId: string } }).record.itemId;
    };
    const step = (title: string) =>
      work(
        ...["assign", "--to", juno, "--title", title, "--done-when", "It is corrected."],
        ...["--from", "none"],
      );
    const open = await step("Name the wait.");
    const closed = await step("Name the bound.");
    await work("done", closed, "--commit", commit, "--learned", "none");
    expect(await holdingRecords(root, [open, closed, ABSENT])).toEqual(
      new Map([
        [open, "open"],
        [closed, "closed"],
        [ABSENT, "absent"],
      ]),
    );
  });

  it("says nothing of a project whose store keeps no work records", async () => {
    const { root } = await repository(21);
    expect(await holdingRecords(root, [ABSENT])).toBeNull();
  });
});
