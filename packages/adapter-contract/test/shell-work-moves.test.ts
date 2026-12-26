import { describe, expect, it } from "vitest";

import { shellRecordsWork } from "../src/shell.js";

describe("a command that changes a work record (ADR-0928)", () => {
  it.each([
    "lervo work done pli_1 --commit abc",
    "cd /repo && lervo work assign --to agt_1 --title 'x' --done-when 'y'",
    "lervo work list; lervo work next none",
    "(cd /repo && lervo work done pli_1)",
    "if true; then lervo work done pli_1; fi",
  ])("reads %s as one", (command) => {
    expect(shellRecordsWork(command)).toBe(true);
  });

  it.each([
    "lervo work list --json",
    "(lervo work list)",
    "lervo work",
    "lervo workstream update",
    "echo 'lervo work done pli_1'",
    "git commit -m 'lervo work done'",
  ])("does not read %s as one", (command) => {
    expect(shellRecordsWork(command)).toBe(false);
  });
});
