// What a declaration's inspection of the changed repository keeps for the next one (ADR-1107),
// through the real hooks.
import { access, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { runCli } from "../src/main.js";
import { readStoppedPreparationAttention } from "../src/stopped-preparation-attention.js";
import {
  removeTerminalHookRepositories,
  terminalEvents,
  terminalHook,
  terminalHookRepository,
} from "./terminal-hook-repository-fixture.js";

afterEach(removeTerminalHookRepositories);

const preparation = ".lervo/state/knowledge/indexes/query-preparation";
const recorded = ".lervo/state/terminal-integration/knowledge-lifecycle-cache.json";
const caches = [
  "file-reads",
  "source-units",
  "document-facts",
  "author-histories",
  "document-revisions",
  "staleness-judgments",
];

it("keeps its readings, and names on the error output each one it could not store", async () => {
  const root = await terminalHookRepository(12);
  await terminalHook(root, {
    hook_event_name: "UserPromptSubmit",
    session_id: "declaring-session",
    turn_id: "turn-1",
    prompt: "Raise the password limit.",
  });
  const [context] = await terminalEvents(root, ["terminal.context.prepared"]);
  const observation = String(context?.payload.observationId);
  const declare = async (content: string) => {
    await writeFile(resolve(root, "later.ts"), content);
    await rm(resolve(root, recorded), { force: true });
    const err: string[] = [];
    const code = await runCli(
      ["terminal", "declare", "--provider", "claude", "--observation", observation, "--stdin"],
      {
        cwd: root,
        stdout: () => undefined,
        stderr: (message) => err.push(message),
        stdin: async () =>
          JSON.stringify({
            taskMode: "change",
            canonicalizationDisposition: "canonical_sources_current",
            canonicalizationOutcome: {
              schemaVersion: 1,
              kind: "no_durable_change",
              summary: "The edit changes no documented rule.",
              reasonCode: "implementation_only",
              sourcePaths: ["later.ts"],
            },
            knowledgeDisposition: "pending_background",
            deliberationDisposition: "not_requested",
            deliberationId: null,
          }),
      },
    );
    expect(code, err.join("")).toBe(0);
    const { issues } = JSON.parse(await readFile(resolve(root, recorded), "utf8"));
    return { issues, stderr: err.join("") };
  };

  const kept = await declare("export const first = 1;\n");
  expect(kept.stderr).toBe("");
  for (const cache of caches) await access(resolve(root, preparation, `${cache}.cache`));

  await rm(resolve(root, preparation), { recursive: true });
  await writeFile(resolve(root, preparation), "not a directory\n");
  const unstored = await declare("export const second = 2;\n");
  expect(unstored.issues).toEqual(kept.issues);
  for (const cache of caches)
    expect(unstored.stderr.split(`the ${cache} preparation cache`).length - 1).toBe(1);
  expect(unstored.stderr).toContain("The next declaration prepares it again.");
  // A cache that was named is still not stored (ADR-0838).
  // The concept files are kept once they are two seconds old, so only a slow run has some to store.
  const waiting = await readStoppedPreparationAttention([root]);
  const named = waiting.map(({ detail }) => detail?.split(" · ")[0]);
  expect(named.filter((cache) => cache !== "concept-files").sort()).toEqual([...caches].sort());
  for (const cache of named) expect(unstored.stderr).toContain(`the ${cache} preparation cache`);
}, 120_000);
