import { readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { AGENT_MEMORY_STATE_ROOT } from "./agent-memory-git.js";
import { readPrivate, writePrivate } from "./instruction-capture-private-file.js";

/**
 * The branch heads agents pushed, each until the checks on it were read (ADR-0896): one private
 * record per commit, written at the end of the turn that pushed it. A head pushed again keeps its
 * newest push. One that cannot be read waits with why, and one given up is counted, never dropped
 * in silence.
 */
export const PUSHED_HEADS = `${AGENT_MEMORY_STATE_ROOT}/pushed`;
/** Four days of the most one team pushed in a day (239); past it the oldest go, and are counted. */
const MAXIMUM_HEADS = 1_024;
/** A forge out of reach for longer than this loses the head's checks. */
const RETENTION_MS = 7 * 24 * 3_600_000;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const REF = /^refs\/heads\/[!-~]{1,239}$/u;
const AGENT_ID = /^agt_[a-f0-9]{24}$/u;
const WORKSPACE_ID = /^wsp_[a-f0-9]{24}$/u;

export interface PushedHead {
  readonly schemaVersion: 1;
  readonly agentId: string;
  readonly workspaceId: string | null;
  readonly commit: string;
  readonly ref: string;
  /** When the turn that pushed it ended, and its place among that turn's pushes. */
  readonly pushedAt: string;
  readonly order: number;
  /** The last read that settled nothing: why, or null when its checks were still running. */
  readonly waiting: { readonly at: string; readonly unread: string | null } | null;
}

function validHead(value: unknown): value is PushedHead {
  const head = value as PushedHead | null;
  return (
    typeof head === "object" &&
    head !== null &&
    head.schemaVersion === 1 &&
    AGENT_ID.test(head.agentId) &&
    (head.workspaceId === null || WORKSPACE_ID.test(head.workspaceId)) &&
    COMMIT.test(head.commit) &&
    REF.test(head.ref) &&
    Number.isFinite(Date.parse(head.pushedAt)) &&
    Number.isSafeInteger(head.order) &&
    (head.waiting === null ||
      (typeof head.waiting === "object" &&
        Number.isFinite(Date.parse(head.waiting.at)) &&
        (head.waiting.unread === null || typeof head.waiting.unread === "string")))
  );
}

const write = (root: string, head: PushedHead) =>
  writePrivate(root, PUSHED_HEADS, `${head.commit}.json`, head);

/** Keeps the heads one turn pushed, in the order it pushed them. It rejects when one is not kept. */
export async function keepPushedHeads(
  root: string,
  pushed: {
    readonly agent: { readonly agentId: string; readonly workspaceId: string | null };
    readonly heads: readonly { readonly commit: string; readonly ref: string }[];
    readonly at: Date;
  },
): Promise<void> {
  for (const [order, { commit, ref }] of pushed.heads.entries()) {
    const head: PushedHead = {
      schemaVersion: 1,
      agentId: pushed.agent.agentId,
      workspaceId: pushed.agent.workspaceId,
      commit,
      ref,
      pushedAt: pushed.at.toISOString(),
      order,
      waiting: null,
    };
    if (!validHead(head)) throw new Error("pushed_head_invalid");
    await write(root, head);
  }
}

/** The kept heads in the order they were pushed, and how many were given up unread. */
export async function listPushedHeads(
  root: string,
  now: Date,
): Promise<{ heads: PushedHead[]; givenUp: number }> {
  const directory = resolve(root, PUSHED_HEADS);
  let names: string[];
  try {
    names = (await readdir(directory)).filter((name) => /^[a-f0-9]+\.json$/u.test(name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { heads: [], givenUp: 0 };
    throw error;
  }
  const heads: PushedHead[] = [];
  let givenUp = 0;
  for (const name of names) {
    const value = await readPrivate(root, PUSHED_HEADS, name);
    const kept = validHead(value) && name === `${value.commit}.json` ? value : null;
    if (kept !== null && now.getTime() - Date.parse(kept.pushedAt) < RETENTION_MS) heads.push(kept);
    else {
      await rm(resolve(directory, name), { force: true });
      givenUp += 1;
    }
  }
  heads.sort(
    (left, right) =>
      Date.parse(left.pushedAt) - Date.parse(right.pushedAt) || left.order - right.order,
  );
  for (const head of heads.splice(0, Math.max(0, heads.length - MAXIMUM_HEADS))) {
    await removePushedHead(root, head);
    givenUp += 1;
  }
  return { heads, givenUp };
}

export async function removePushedHead(root: string, head: PushedHead): Promise<void> {
  await rm(resolve(root, PUSHED_HEADS, `${head.commit}.json`), { force: true });
}

/** Keeps the head for a later read, with why this one settled nothing. */
export async function holdPushedHead(
  root: string,
  head: PushedHead,
  unread: string | null,
  now: Date,
): Promise<void> {
  await write(root, { ...head, waiting: { at: now.toISOString(), unread } });
}
