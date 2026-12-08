import { watchOpenProcessCostScopes, withProcessCostScope } from "@lervo/repository-knowledge";
import { afterEach, expect, it } from "vitest";

import { terminalContextExitLine } from "../src/terminal-context-exit-line.js";
import { withinTerminalDeadline } from "../src/terminal-hook-budget.js";

const closes: (() => void)[] = [];
afterEach(() => {
  for (const close of closes.splice(0)) close();
});

it("names the step a delivery its deadline gave up on still waits in (pli_c65a9dd1)", async () => {
  closes.push(watchOpenProcessCostScopes());
  let end!: () => void;
  const stuck = new Promise<void>((resolve) => (end = resolve));
  const abandoned = withinTerminalDeadline(performance.now() + 10, "knowledge_delivery", () =>
    withProcessCostScope("rules", () => stuck),
  );
  await expect(abandoned).rejects.toThrow("hook_deadline_exceeded");
  const line = terminalContextExitLine(
    1,
    "run_limit",
    "tool",
    ["knowledge_delivery"],
    new Date("2026-12-08T07:00:00.000Z"),
  );
  expect(line).toMatchObject({
    at: "2026-12-08T07:00:00.000Z",
    contextServerExit: {
      lane: 1,
      reason: "run_limit",
      kind: "tool",
      running: ["knowledge_delivery"],
      open: [
        { scope: "knowledge_delivery", count: 1 },
        { scope: "knowledge_delivery/rules", count: 1 },
      ],
      openOmitted: 0,
    },
  });
  // Code names and counts only: the line carries no path, session, or prompt.
  for (const scope of line.contextServerExit.open)
    expect(Object.keys(scope).sort()).toEqual(["ageMilliseconds", "count", "scope"]);
  end();
  await stuck;
  await new Promise((settled) => setImmediate(settled));
  expect(terminalContextExitLine(1, "run_limit", "tool", []).contextServerExit.open).toEqual([]);
});
