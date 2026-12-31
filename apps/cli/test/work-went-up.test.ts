// Work that rule 2 sent up is still its worker's to finish (pli_bd589fe0): the real command, records,
// and work room, with a worker whose turns end twice with nothing.
import { expect, it } from "vitest";

import { useSessionFixture } from "./agent-session-fixture.js";
import { assign, setup, type At } from "./work-own-words-fixture.js";

useSessionFixture();

/** Work Juno gave Orin, which went up to Juno after two turns that brought nothing. */
async function wentUp(): Promise<{ at: At; itemId: string }> {
  const at = await setup();
  const { itemId } = (await assign(at, "--message", "Look first.")).record!;
  await at.ended(at.juno, "Given to Orin.");
  for (let turn = 0; turn < 2; turn += 1) {
    const call = (await at.room.due()).find(({ agentId }) => agentId === at.orin);
    expect(call).toBeDefined();
    await at.began(call!);
    await at.ended(at.orin, "Still counting.");
  }
  return { at, itemId };
}

it("takes the worker's result after its work went up, and tells the worker that it may", async () => {
  const { at, itemId } = await wentUp();
  expect((await at.ledger()).records.get(itemId)).toMatchObject({
    with: { agentId: at.juno },
    worker: { agentId: at.orin },
    result: null,
  });

  const list = await at.runText(at.orin, "list");
  expect(list.stdout).toContain(
    `with ${at.juno}; if you finished it, \`lervo work done\` still gives its result`,
  );
  expect((await at.runText(at.juno, "list")).stdout).not.toContain("if you finished it");

  const done = await at.run(at.orin, "done", itemId, "--message", "The count is 12.");
  expect(done).toMatchObject({ code: 0, record: { itemId, result: { verdict: null } } });
  expect((await at.ledger()).records.get(itemId)).toMatchObject({ with: { agentId: at.juno } });
}, 60_000);

it("shows the result to the agent that decides, whose turn ran when it came (Nari)", async () => {
  const { at, itemId } = await wentUp();
  const call = (await at.room.due()).find(({ agentId }) => agentId === at.juno);
  expect(call).toBeDefined();
  await at.began(call!);
  expect((await at.run(at.orin, "done", itemId, "--message", "The count is 12.")).code).toBe(0);
  const next = await at.ended(at.juno, "I am thinking about it.");
  expect((await at.ledger()).records.get(itemId)).toMatchObject({ with: { agentId: at.juno } });
  const shown = next.filter(({ agentId }) => agentId === at.juno);
  expect(shown).toHaveLength(1);
  expect(shown[0]!.text).toContain("The count is 12.");
  expect(shown[0]!.text).toContain(itemId);
}, 60_000);
