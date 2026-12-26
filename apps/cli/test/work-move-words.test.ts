// Which kept words count as a change's own (pli_50ee5baf), decided from the exchanges alone.
import type { WorkAgent } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { ownWordsBy, saidWith } from "../src/work-move-words.js";
import type { WorkExchange } from "../src/work-words-store.js";

const agent = (agentId: string): WorkAgent => ({
  kind: "agent",
  agentId,
  workspaceId: "wsp_room",
});
const juno = agent("agt_juno");
const orin = agent("agt_orin");
const haru = agent("agt_haru");
const time = (second: number) => `2026-12-26T00:00:0${second}.000Z`;
/** The message `by` gave with its change that left the record at this revision, a second each. */
const message = (by: WorkAgent, revision: number): WorkExchange => ({
  revision,
  cause: "assigned",
  by: { agentId: by.agentId, workspaceId: by.workspaceId },
  at: time(revision),
  text: `Words at ${revision}`,
  message: true,
});

describe("whose own words a call carries (Bora, #2558)", () => {
  it("takes the newest that came since the last call, at or after the change that calls", () => {
    const kept = [message(juno, 1), message(orin, 3)];
    expect(ownWordsBy(kept, { called: 0, made: 3, to: haru })).toEqual(orin);
    expect(ownWordsBy(kept, { called: 0, made: null, to: haru })).toEqual(orin);
    // Words before the change that calls speak of an earlier one.
    expect(ownWordsBy([message(juno, 1)], { called: 0, made: 3, to: haru })).toBeNull();
  });

  it("leaves out words an earlier call already carried", () => {
    const kept = [message(juno, 2)];
    expect(ownWordsBy(kept, { called: 1, made: null, to: haru })).toEqual(juno);
    expect(ownWordsBy(kept, { called: 2, made: null, to: haru })).toBeNull();
  });

  it("leaves out the called agent's own words and a turn's last words", () => {
    const { message: _own, ...turn } = message(orin, 3);
    const kept = [message(juno, 1), message(haru, 2), turn];
    expect(ownWordsBy(kept, { called: 0, made: null, to: haru })).toEqual(juno);
    expect(ownWordsBy([message(haru, 2)], { called: 0, made: null, to: haru })).toBeNull();
  });

  it("counts an agent's words with its change from that change on, and no other agent's", () => {
    const kept = [message(juno, 2)];
    expect(saidWith(kept, juno, time(2))).toBe(true);
    expect(saidWith(kept, juno, time(1))).toBe(true);
    expect(saidWith(kept, juno, time(3))).toBe(false);
    expect(saidWith(kept, orin, time(2))).toBe(false);
  });
});
