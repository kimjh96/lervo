// The hooks of calls a provider runs at once read the session's state beside each other. Each keeps
// what it marked, so what either gave does not come again (ADR-0989's state, pli_f4dc6049).
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { expect, it, vi } from "vitest";

import { deliverTerminalKnowledge } from "../src/terminal-knowledge-delivery.js";
import {
  knowledgeDeliveryStateDirectory,
  readTerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";
import {
  afterFixtureCommit,
  commitRule,
  pathRule,
  repository,
  sessionStart,
  tool,
} from "./knowledge-delivery-fixture.js";

/** Runs once, between what the next hook reads of the state and what it writes. */
const besides = vi.hoisted(() => ({ run: null as (() => Promise<unknown>) | null }));

vi.mock("../src/terminal-shell-writes.js", async (original) => {
  const actual = await original<typeof import("../src/terminal-shell-writes.js")>();
  return {
    ...actual,
    readShellWrites: async (input: Parameters<typeof actual.readShellWrites>[0]) => {
      const writes = await actual.readShellWrites(input);
      const { run } = besides;
      besides.run = null;
      await run?.();
      return writes;
    },
  };
});

it("keeps the marks another call's hook wrote while this one ran", async () => {
  const root = await repository();
  await sessionStart(root, "startup");
  const directory = (await knowledgeDeliveryStateDirectory(root, false))!;
  const [name] = readdirSync(directory).filter((entry) => entry.endsWith(".json"));
  const file = resolve(directory, name!);
  const before = readFileSync(file, "utf8");
  await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
  const besides = readFileSync(file, "utf8");
  expect(besides).toContain(pathRule);
  writeFileSync(file, before);
  const answer = await deliverTerminalKnowledge({
    evidenceRoot: root,
    executionRoot: root,
    provider: "claude",
    providerSessionId: "session-1",
    calls: [{ kind: "action", action: "commit" }],
    characterLimit: 4000,
    occasion: "toolu_commit",
    agentId: null,
    deadlineMs: Number.POSITIVE_INFINITY,
    now: new Date(),
    environment: {},
    // The read's hook ends here: after this one read the state, and before it writes its own marks.
    opened: () => writeFileSync(file, besides),
  });
  expect(answer.text).toContain(commitRule);
  const { delivered } = await readTerminalKnowledgeSession(root, "claude", "session-1");
  expect(Object.keys(delivered)).toEqual(expect.arrayContaining([pathRule, commitRule]));
});

it.each([
  { first: "git commit -m x", last: "./other.sh" },
  { first: "./other.sh", last: "git commit -m x" },
])(
  "still looks for what a command may write when `$first` ends first",
  async ({ first, last }) => {
    const root = await repository();
    await sessionStart(root, "startup");
    await afterFixtureCommit();
    let calls = 0;
    const bash = (command: string) =>
      tool(root, "Bash", { command }, { tool_use_id: `toolu_${(calls += 1)}` });
    const unproven = async () =>
      (await readTerminalKnowledgeSession(root, "claude", "session-1")).unprovenWrites;
    // Held until the session has every rule it needs, so neither call below is.
    for (let held = 0; held < 3; held += 1) await bash("git commit -m x");
    await bash("./build.sh");
    const before = await unproven();
    expect(before).toBeDefined();
    // The first hook starts and ends after the last one read the state and before it writes its own.
    besides.run = () => bash(first);
    await bash(last);
    expect(besides.run).toBeNull();
    expect(await unproven()).toMatchObject({ since: before!.since });
    // Alone, a commit's look accounts for the commands before it.
    await bash("git commit -m x");
    expect(await unproven()).toBeUndefined();
  },
  60_000,
);
