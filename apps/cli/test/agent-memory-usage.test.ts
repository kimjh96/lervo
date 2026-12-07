import { describe, expect, it } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import type { CliIo } from "../src/types.js";

function io() {
  const err: string[] = [];
  const value: CliIo = { cwd: "/", stdout: () => undefined, stderr: (line) => err.push(line) };
  return { value, err };
}

describe("lervo agent memory's usage (pli_8398ad8b)", () => {
  it("names every memory action when none, or an unknown one, is given", async () => {
    for (const args of [["memory"], ["memory", "list"]]) {
      const { value, err } = io();
      expect(await runAgentCommand(args, value)).toBe(1);
      const text = err.join("");
      expect(text).toContain("record, show, recall, usage, report, promote, or retire");
      for (const action of ["record", "show", "usage", "recall", "report", "promote", "retire"])
        expect(text).toContain(`lervo agent memory ${action} `);
    }
  });
});
