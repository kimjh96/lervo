// Work that rule 2 sent up is still its worker's to finish (pli_bd589fe0): the real command, records,
// and work room, with a worker whose turns end twice with nothing.
import { expect, it } from "vitest";

import { useSessionFixture } from "./agent-session-fixture.js";
import { assign, setup } from "./work-own-words-fixture.js";

useSessionFixture();

it("takes the worker's result after its work went up, and tells the worker that it may", async () => {
  const at = await setup();
  const { itemId } = (await assign(at, "--message", "Look first.")).record!;
  await at.ended(at.juno, "Given to Orin.");
  for (let turn = 0; turn < 2; turn += 1) {
    const call = (await at.room.due()).find(({ agentId }) => agentId === at.orin);
    expect(call).toBeDefined();
    await at.began(call!);
    await at.ended(at.orin, "Still counting.");
  }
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
