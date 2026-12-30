// Handing aged document proposals to one agent at a time (ADR-1154): no proposal reaches two
// sessions while one has it, one offer stays within its length, and what was left, never shown, or
// cut is handed on.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { InspectedDocumentProposal } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runKnowledgeProposal } from "../src/knowledge-proposal-command.js";
import {
  MAXIMUM_HANDED_PROPOSALS,
  PROPOSAL_HOLD_HOURS,
  proposalsToHand,
} from "../src/knowledge-proposal-handing.js";
import { offerDocumentProposals } from "../src/knowledge-proposal-offer.js";
import { PROPOSAL_OFFER_CHARACTERS } from "../src/knowledge-proposal-offer-text.js";
import {
  proposalGateStatePath,
  readProposalGateState,
  updateProposalGateState,
} from "../src/knowledge-proposal-state.js";
import {
  at,
  checkoutWithProposal,
  DAY_MS,
  launchAgent,
  PROPOSED,
  proposalEvents,
  roots,
  STAGED,
} from "./knowledge-proposal-fixture.js";
import { git } from "./knowledge-store-fixture.js";
import { KNOWLEDGE_CYCLE_TEST_TIMEOUT_MS } from "./knowledge-store-view-cycle.js";

const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-proposal-handing-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const AGED = new Date(at.getTime() + 8 * DAY_MS);
const HOLD_MS = PROPOSAL_HOLD_HOURS * 60 * 60_000;
const later = (milliseconds: number) => new Date(AGED.getTime() + milliseconds);
const documents = (count: number) =>
  Array.from({ length: count }, (_, index) => `docs/part-${String(index).padStart(3, "0")}.md`);
const agent = (digit: string) => ({ session: `session-${digit}`, id: `agt_${digit.repeat(24)}` });
const [first, second, third] = [agent("1"), agent("2"), agent("3")];

async function gate(root: string, { session }: { session: string }, now = AGED, room?: number) {
  return offerDocumentProposals({
    evidenceRoot: root,
    executionRoot: root,
    provider: "claude",
    providerSessionId: session,
    now,
    ...(room === undefined ? {} : { room }),
  });
}

/** The proposals an answer that was really shown offered. */
async function shown(...input: Parameters<typeof gate>): Promise<string[]> {
  const answer = await gate(...input);
  if (answer.status !== "offered") {
    expect(answer).toEqual({ status: "none" });
    return [];
  }
  await answer.shown();
  return answer.proposalIds;
}

/** Runs `lervo knowledge proposal` as the first agent's session does. */
async function settle(root: string, args: string[]) {
  const errors: string[] = [];
  const code = await runKnowledgeProposal(
    args,
    {
      cwd: root,
      stdin: async () => "",
      stdout: () => undefined,
      stderr: (line) => errors.push(line),
    },
    { ...process.env, CLAUDE_CODE_SESSION_ID: first.session },
    AGED,
  );
  expect({ code, errors }).toEqual({ code: 0, errors: [] });
}

async function agedCheckout(count: number) {
  const made = await checkoutWithProposal(PROPOSED, documents(count));
  for (const { session, id } of [first, second, third]) await launchAgent(session, id);
  return made;
}

describe("which aged proposals an agent may be handed", () => {
  const proposal = (
    index: number,
    kinds: InspectedDocumentProposal["kinds"] = ["normalization"],
  ) => ({
    itemId: `item-${index}`,
    itemContentHash: "sha256:a",
    storedAt: new Date(at.getTime() + index).toISOString(),
    kinds,
  });

  it("puts what corrects a document before what rewords one", () => {
    const aged = [proposal(0), proposal(1), proposal(2, ["freshness", "normalization"])];
    const handed = proposalsToHand({ applications: [], handings: [] }, aged, first.id, AGED);
    expect(handed.map(({ itemId }) => itemId)).toEqual(["item-2", "item-0", "item-1"]);
  });

  it("remembers every proposal a week of batches applied", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-proposal-applied-"));
    roots.push(root);
    const aged = Array.from({ length: 9 * 7 * MAXIMUM_HANDED_PROPOSALS }, (_, index) =>
      proposal(index),
    );
    await updateProposalGateState(root, (state) => ({
      ...state,
      applications: aged.map(({ itemId, itemContentHash }) => ({
        itemId,
        itemContentHash,
        path: `docs/${itemId}.md`,
        appliedHash: "sha256:b",
        at: AGED.toISOString(),
      })),
    }));
    expect(proposalsToHand(await readProposalGateState(root), aged, first.id, AGED)).toEqual([]);
  });
});

describe("handing aged proposals over", { timeout: KNOWLEDGE_CYCLE_TEST_TIMEOUT_MS }, () => {
  it("gives each of 160 aged proposals to one agent, a few at a time, within one length", async () => {
    const { root, proposalIds } = await agedCheckout(160);
    // Both ask at once, as two prompts do.
    const answers = await Promise.all([gate(root, first), gate(root, second)]);
    const offered = answers.filter((answer) => answer.status === "offered");
    expect(offered).toHaveLength(1);
    const [answer] = offered;
    if (answer?.status !== "offered") return;
    expect(answer.proposalIds).toHaveLength(MAXIMUM_HANDED_PROPOSALS);
    expect(answer.text.length).toBeLessThanOrEqual(PROPOSAL_OFFER_CHARACTERS);
    await answer.shown();
    // The other agent is handed others at its next prompt, and neither more within a day.
    const [one, other] = answers[0]?.status === "offered" ? [first, second] : [second, first];
    const handed = [...answer.proposalIds, ...(await shown(root, other))];
    expect(await shown(root, one)).toEqual([]);
    expect(await shown(root, one, later(HOLD_MS - 1))).toEqual([]);
    // Left alone, its time ends, and the ones nobody has had yet come first.
    handed.push(...(await shown(root, one, later(HOLD_MS))));
    handed.push(...(await shown(root, third, later(HOLD_MS))));
    expect(handed).toHaveLength(4 * MAXIMUM_HANDED_PROPOSALS);
    expect(new Set(handed).size).toBe(handed.length);
    expect(proposalIds).toEqual(expect.arrayContaining(handed));
    // The store says only of those that they were offered.
    const events = await proposalEvents(root);
    expect(events.map((event) => event.proposalId).toSorted()).toEqual(handed.toSorted());
  });

  it("hands every proposal on until none is left out, and an ignored one again", async () => {
    const { root, proposalIds } = await agedCheckout(MAXIMUM_HANDED_PROPOSALS + 1);
    const seen = [
      ...(await shown(root, first)),
      ...(await shown(root, second, later(HOLD_MS))).slice(0, 1),
    ];
    expect(seen.toSorted()).toEqual(proposalIds.toSorted());
    // What every agent left is handed again, the one handed longest ago before the others.
    const again = await shown(root, first, later(2 * HOLD_MS));
    expect(again).toHaveLength(MAXIMUM_HANDED_PROPOSALS);
    expect(again).toContain(seen[MAXIMUM_HANDED_PROPOSALS - 1]);
  });

  it("hands neither what was applied nor another batch to the agent that finished one", async () => {
    const { root } = await agedCheckout(MAXIMUM_HANDED_PROPOSALS + 2);
    const batch = await shown(root, first);
    for (const id of batch.slice(1)) await settle(root, ["apply", id]);
    await settle(root, ["decline", batch[0]!, "--reason", "incorrect"]);
    // The agent that finished is not given the next one in the same day: committing what it
    // applied would otherwise bring batch after batch into its own work.
    expect(await shown(root, first)).toEqual([]);
    const next = await shown(root, second);
    expect(next).toHaveLength(2);
    // What was applied waits for its pull request, also after the hold.
    const past = await shown(root, third, later(HOLD_MS));
    expect(past.toSorted()).toEqual(next.toSorted());
  });

  it("remembers a batch none of which is pending any more", async () => {
    const { root } = await agedCheckout(2 * MAXIMUM_HANDED_PROPOSALS + 1);
    for (const id of await shown(root, first))
      await settle(root, ["decline", id, "--reason", "incorrect"]);
    // Another agent's batch rewrites the state, and one proposal is still free.
    expect(await shown(root, second)).toHaveLength(MAXIMUM_HANDED_PROPOSALS);
    expect(await shown(root, first)).toEqual([]);
    expect(await shown(root, third)).toHaveLength(1);
  });

  it("does not count what no answer showed, and hands it on within minutes", async () => {
    const { root } = await agedCheckout(1);
    expect(await gate(root, first)).toMatchObject({ status: "offered" });
    expect(await proposalEvents(root)).toEqual([]);
    expect(await shown(root, second)).toEqual([]);
    expect(await shown(root, second, later(5 * 60_000))).toHaveLength(1);
  });

  it("offers only the lines the answer has room for, and records only those", async () => {
    const { root } = await agedCheckout(3);
    const all = await gate(root, first);
    if (all.status !== "offered") throw new Error("nothing was offered");
    const lines = all.text.split("\n- ");
    expect(lines).toHaveLength(4);
    const now = later(5 * 60_000);
    // One character less than the whole text needs.
    const cut = await gate(root, second, now, all.text.length - 1);
    if (cut.status !== "offered") throw new Error("nothing was offered");
    expect(cut.proposalIds).toHaveLength(2);
    await cut.shown();
    const events = await proposalEvents(root);
    expect(events.map((event) => event.proposalId).toSorted()).toEqual(cut.proposalIds.toSorted());
    // No room at all offers nothing and holds nothing.
    const next = later(5 * 60_000 + HOLD_MS);
    expect(await gate(root, third, next, 0)).toEqual({ status: "none" });
    expect(await shown(root, first, next)).toHaveLength(3);
  });

  it("offers a session what its own change touches, whoever was handed it", async () => {
    const { root, proposalIds } = await agedCheckout(1);
    expect(await shown(root, first)).toEqual(proposalIds);
    await writeFile(join(root, documents(1)[0]!), STAGED);
    git(root, "add", ".");
    const answer = await gate(root, second);
    expect(answer).toMatchObject({ status: "offered", proposalIds });
    expect(answer.status === "offered" && answer.text).toContain("this change touches");
    if (answer.status === "offered") await answer.shown();
    const { handings } = JSON.parse(await readFile(proposalGateStatePath(root), "utf8")) as {
      handings: { agentId: string }[];
    };
    expect(handings.map(({ agentId }) => agentId)).toEqual([first.id]);
  });

  it("keeps an agent's batch its batch when its other session touches the documents", async () => {
    const { root, proposalIds } = await agedCheckout(MAXIMUM_HANDED_PROPOSALS + 1);
    const batch = await shown(root, first);
    for (const path of documents(MAXIMUM_HANDED_PROPOSALS + 1))
      if (batch.includes(proposalIds[documents(proposalIds.length).indexOf(path)]!))
        await writeFile(join(root, path), STAGED);
    git(root, "add", ".");
    const sibling = agent("4");
    await launchAgent(sibling.session, first.id);
    expect((await shown(root, sibling)).toSorted()).toEqual(batch.toSorted());
    expect(await shown(root, first, later(HOLD_MS - 1))).toEqual([]);
  });

  it("brings the rest of what a change touches at a later prompt when one text is full", async () => {
    const { root, proposalIds } = await agedCheckout(20);
    for (const path of documents(20)) await writeFile(join(root, path), STAGED);
    git(root, "add", ".");
    const offered: string[] = [];
    for (let prompt = 0; prompt < 20; prompt += 1) {
      const answer = await gate(root, first, at);
      if (answer.status !== "offered") break;
      expect(answer.text.length).toBeLessThanOrEqual(PROPOSAL_OFFER_CHARACTERS);
      await answer.shown();
      offered.push(...answer.proposalIds);
    }
    expect(offered.toSorted()).toEqual(proposalIds.toSorted());
  });
});
