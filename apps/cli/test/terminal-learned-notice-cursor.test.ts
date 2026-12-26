import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { expect, it, onTestFinished } from "vitest";

import { LEARNED_NOTICE_CURSOR_UNREAD } from "../src/learned-notice-format.js";
import { writeLearnedNotice } from "../src/learned-notice-state.js";
import { prepareTerminalPromptContext } from "../src/terminal-prompt-context.js";
import { TURN_GOVERNANCE_UNREAD } from "../src/turn-governance-record.js";

async function promptContext(root: string, providerSessionId?: string) {
  return prepareTerminalPromptContext({
    root,
    provider: "claude",
    prompt: "Continue",
    observationId: "tobs_learnedcursor",
    workspaceBinding: null,
    ...(providerSessionId === undefined ? {} : { providerSessionId }),
    timing: {
      measure: async (_id, run) => run(),
      measureChild: async (_id, _parent, run) => run(),
      finalize: () => null,
    },
  });
}

it("says which kept record a prompt could not open, and shows nothing that would write over it", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-learned-prompt-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_learnedcursor" }));
  await writeLearnedNotice(root, {
    schemaVersion: 1,
    observedAt: new Date().toISOString(),
    throughCommit: "b".repeat(40),
    counts: { owner_rule: 1, skill: 0, canonical: 0, freshness: 0, effect: 0, updated: 0 },
    entries: [{ kind: "owner_rule", path: "docs/r.md", title: null, links: [] }],
  });
  expect((await promptContext(root)).learnedNotice).toMatchObject({
    throughCommit: "b".repeat(40),
  });

  // A directory where the cursor belongs, and a file where it would be moved aside to.
  await mkdir(resolve(root, ".lervo/state/learned-notice-cursor.json"));
  const setAside = resolve(root, ".lervo/state/knowledge/set-aside");
  await mkdir(dirname(setAside), { recursive: true });
  await writeFile(setAside, "");
  const held = await promptContext(root);
  expect(held.learnedNotice).toBeUndefined();
  expect(held.additionalContext).toContain(LEARNED_NOTICE_CURSOR_UNREAD);
  expect(held.additionalContext).not.toContain(TURN_GOVERNANCE_UNREAD);

  // The same for the turn checks, which only a provider session's prompt reads.
  await mkdir(resolve(root, ".lervo/state/turn-governance.json"));
  const unread = await promptContext(root, "session-1");
  expect(unread.governance).toBeUndefined();
  expect(unread.additionalContext).toContain(TURN_GOVERNANCE_UNREAD);
});
