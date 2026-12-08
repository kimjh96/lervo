// ADR-0797, "The denial asks only for later lines": the tool hook's second can run out between the
// mark and the answer. A finding is then never marked denied for a call that ran, so the next call
// is denied for it (Orin's review of #1568, pli_7730261268d655cce8d80761).
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { sha256 } from "@lervo/repository-knowledge";
import {
  readTurnLineChecks,
  TURN_LINE_CHECK_RECORD_PATH,
  updateTurnLineChecks,
} from "@lervo/repository-knowledge-runtime";
import { withSqliteFileLock } from "@lervo/sqlite-connection";

let root = "";
let lookupMs = 0;
vi.mock("../src/terminal-roots.js", () => ({
  resolveTerminalRoots: async () => ({ evidenceRoot: root, executionRoot: root }),
}));
vi.mock("../src/session-agent.js", () => ({
  lookUpSessionAgent: async () => {
    await new Promise((done) => setTimeout(done, lookupMs));
    return { status: "agent", agent: { agentId: "agt_noel" } };
  },
}));

const { turnLineCheckWithinHook, TURN_LINE_CHECK_HOOK_BUDGET_MS } =
  await import("../src/turn-line-check-tool.js");

afterEach(async () => {
  if (root !== "") await rm(root, { recursive: true, force: true });
  root = "";
});

it("denies a later call for a finding whose mark the hook's second ran out on", async () => {
  root = await mkdtemp(join(tmpdir(), "lervo-line-check-deadline-"));
  const at = new Date().toISOString();
  await updateTurnLineChecks(
    root,
    () => ({
      checks: [
        {
          checkId: "lck_found",
          sessionDigest: sha256("session-1"),
          agentId: "agt_noel",
          ruleIds: ["rule_language"],
          startedAt: at,
          updatedAt: at,
          status: "judged" as const,
          turnKey: "turn-1",
          transcript: { start: 0, end: 10 },
          violations: [
            {
              ruleId: "rule_language",
              kind: "message" as const,
              index: 0,
              quote: "Now the diffs.",
            },
          ],
        },
      ],
      result: undefined,
    }),
    { now: new Date(), waitMs: 1_000 },
  );
  const hook = {
    workingDirectory: root,
    provider: "claude" as const,
    providerSessionId: "session-1",
    transcriptPath: undefined,
  };
  // A slow agent lookup, then another hook's hold of the record's lock: the lock frees just past
  // the hook's second, inside the hook's 300 ms lock wait.
  lookupMs = TURN_LINE_CHECK_HOOK_BUDGET_MS - 50;
  const held = withSqliteFileLock(
    resolve(root, `${TURN_LINE_CHECK_RECORD_PATH}.lock`),
    () => new Promise((done) => setTimeout(done, TURN_LINE_CHECK_HOOK_BUDGET_MS + 100)),
    { waitMs: 0 },
  );
  const first = await turnLineCheckWithinHook(hook);
  await held;
  // The abandoned work finishes, as a context server waits for it before its next hook.
  await new Promise((done) => setTimeout(done, 300));
  const record = await readTurnLineChecks(root, new Date());
  expect(record.status === "read" && record.checks[0]!.deniedAt).toBeUndefined();
  lookupMs = 0;
  const second = await turnLineCheckWithinHook(hook);
  expect(first).toBeNull();
  expect(second).toContain('"Now the diffs."');
  expect(await turnLineCheckWithinHook(hook)).toBeNull();
}, 15_000);
