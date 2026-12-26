import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { expect, it, onTestFinished } from "vitest";

import { writeLearnedNotice } from "../src/learned-notice-state.js";
import { prepareTerminalPromptContext } from "../src/terminal-prompt-context.js";

async function learnedNoticeOfPrompt(root: string) {
  const { learnedNotice } = await prepareTerminalPromptContext({
    root,
    provider: "claude",
    prompt: "Continue",
    observationId: "tobs_learnedcursor",
    workspaceBinding: null,
    timing: {
      measure: async (_id, run) => run(),
      measureChild: async (_id, _parent, run) => run(),
      finalize: () => null,
    },
  });
  return learnedNotice;
}

it("holds a learned notice back while the cursor of what was shown cannot be opened", async () => {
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
  expect(await learnedNoticeOfPrompt(root)).toMatchObject({ throughCommit: "b".repeat(40) });

  // A directory where the cursor belongs, and a file where it would be moved aside to.
  await mkdir(resolve(root, ".lervo/state/learned-notice-cursor.json"));
  const setAside = resolve(root, ".lervo/state/knowledge/set-aside");
  await mkdir(dirname(setAside), { recursive: true });
  await writeFile(setAside, "");
  expect(await learnedNoticeOfPrompt(root)).toBeUndefined();
});
