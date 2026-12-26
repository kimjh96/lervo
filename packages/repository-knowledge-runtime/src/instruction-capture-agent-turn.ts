import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import { MAXIMUM_CAPTURED_AGENT_TURN_BYTES, sha256 } from "@lervo/repository-knowledge";

import {
  boundedUtf8Tail,
  INSTRUCTION_CAPTURE_ROOT,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";
import { listPrivateFiles, UUID_PATTERN } from "./private-directory.js";

const AGENT_TURN_ROOT = `${INSTRUCTION_CAPTURE_ROOT}/agent-turns`;
const MAXIMUM_AGENT_TURN_SLOTS = 16;
const AGENT_TURN_RETENTION_MILLISECONDS = 6 * 3_600_000;
const SESSION_KEY = /^[a-f0-9]{24}$/u;
/** A slot, or what a killed process of a release that wrote its slots in place left beside them. */
const SLOT_FILE = new RegExp(`^(?:[a-f0-9]{24}\\.json|\\.capture-${UUID_PATTERN}\\.tmp)$`, "u");

function sessionKey(provider: "codex" | "claude", providerSessionId: string): string {
  return sha256(`${provider}\0${providerSessionId}`).slice("sha256:".length, "sha256:".length + 24);
}

/**
 * Keeps the latest agent reply of one terminal session so the next owner turn is assessed with
 * it: an implicit correction only makes sense against what the agent just said. One bounded slot
 * per session, overwritten each turn, expiring after six hours.
 */
export async function recordPrecedingAgentTurn(input: {
  repositoryRoot: string;
  provider: "codex" | "claude";
  providerSessionId: string;
  agentTurn: string | null;
  now: Date;
}): Promise<void> {
  const key = sessionKey(input.provider, input.providerSessionId);
  const directory = resolve(input.repositoryRoot, AGENT_TURN_ROOT);
  const slots = await listPrivateFiles(input.repositoryRoot, AGENT_TURN_ROOT, SLOT_FILE);
  if (input.agentTurn === null || input.agentTurn.trim() === "") {
    await rm(resolve(directory, `${key}.json`), { force: true });
    return;
  }
  const others = slots
    .filter(({ name }) => name !== `${key}.json`)
    .sort((left, right) => left.modifiedAt - right.modifiedAt);
  for (const { name } of others.slice(0, Math.max(0, others.length - MAXIMUM_AGENT_TURN_SLOTS + 1)))
    await rm(resolve(directory, name), { force: true });
  await writePrivate(input.repositoryRoot, AGENT_TURN_ROOT, `${key}.json`, {
    schemaVersion: 1,
    text: boundedUtf8Tail(input.agentTurn, MAXIMUM_CAPTURED_AGENT_TURN_BYTES),
    recordedAt: input.now.toISOString(),
  });
}

export async function readPrecedingAgentTurn(input: {
  repositoryRoot: string;
  provider: "codex" | "claude";
  providerSessionId: string;
  now: Date;
}): Promise<string | null> {
  const key = sessionKey(input.provider, input.providerSessionId);
  if (!SESSION_KEY.test(key)) return null;
  const value = (await readPrivate(input.repositoryRoot, AGENT_TURN_ROOT, `${key}.json`)) as {
    schemaVersion?: unknown;
    text?: unknown;
    recordedAt?: unknown;
  } | null;
  if (
    value?.schemaVersion !== 1 ||
    typeof value.text !== "string" ||
    typeof value.recordedAt !== "string" ||
    !(input.now.getTime() - Date.parse(value.recordedAt) < AGENT_TURN_RETENTION_MILLISECONDS)
  )
    return null;
  return value.text;
}

/**
 * Removes agent-turn slots older than their retention, or unreadable ones. One that fails does not
 * keep the others; the first failure is thrown after them.
 */
export async function pruneExpiredAgentTurns(repositoryRoot: string, now: Date): Promise<void> {
  const recordedAtOf = async (name: string): Promise<number> => {
    const value = (await readPrivate(repositoryRoot, AGENT_TURN_ROOT, name)) as {
      recordedAt?: unknown;
    } | null;
    return typeof value?.recordedAt === "string" ? Date.parse(value.recordedAt) : NaN;
  };
  const failures: unknown[] = [];
  for (const slot of await listPrivateFiles(repositoryRoot, AGENT_TURN_ROOT, SLOT_FILE)) {
    try {
      const at = slot.name.endsWith(".json") ? await recordedAtOf(slot.name) : slot.modifiedAt;
      if (!(now.getTime() - at < AGENT_TURN_RETENTION_MILLISECONDS))
        await rm(resolve(repositoryRoot, AGENT_TURN_ROOT, slot.name), { force: true });
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];
}
