// The call that takes a program out of the background band (ADR-1126, ADR-1151).
import { expect, it } from "vitest";

import { hasBackgroundBand, programInBand } from "../src/index.js";

const program = { command: "bunx", args: ["turbo", "run"] };

it("starts a program in the band it is given on macOS, and as it is elsewhere", () => {
  const command = "/usr/sbin/taskpolicy";
  expect(programInBand(program, "utility", "darwin")).toEqual({
    command,
    args: ["-a", "-c", "utility", "bunx", "turbo", "run"],
  });
  expect(programInBand(program, "application", "darwin")).toEqual({
    command,
    args: ["-a", "bunx", "turbo", "run"],
  });
  expect(programInBand(program, "application", "linux")).toEqual(program);
  expect([hasBackgroundBand("darwin"), hasBackgroundBand("linux")]).toEqual([true, false]);
});
