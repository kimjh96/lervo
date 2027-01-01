// The hooks of calls a provider runs at once read the session's state beside each other. Each keeps
// what it marked, so what either gave does not come again (ADR-0989's state, pli_f4dc6049).
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { expect, it } from "vitest";

import { deliverTerminalKnowledge } from "../src/terminal-knowledge-delivery.js";
import {
  knowledgeDeliveryStateDirectory,
  readTerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";
import {
  commitRule,
  pathRule,
  repository,
  sessionStart,
  tool,
} from "./knowledge-delivery-fixture.js";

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
