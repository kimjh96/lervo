// ADR-0700: a turn is never cut off when its work changes, yet its agent should not finish work
// that is no longer its own. When somebody else drops, puts aside, closes, hands on, or stops the
// record a turn is for, the agent's next tool call says so, once, beside the rules it brings. A
// change that leaves the record with the agent, such as an answer or a result from below, comes as
// a call after the turn and is not said here.
import { dirname, resolve } from "node:path";

import { openReadOnlyProjectStorage } from "@lervo/project-storage";
import {
  sameParty,
  type TerminalIntegrationProvider,
  type WorkAgent,
  type WorkLedger,
  type WorkParty,
} from "@lervo/repository-knowledge";
import {
  readPrivateJsonFile,
  readWorkLedger,
  writePrivateJsonFile,
} from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { providerSessionDigest } from "./hosted-session-events.js";
import { withPrivateFileLock } from "./private-file-lock.js";
import type { SessionAgent } from "./session-agent.js";
import { workLine } from "./work-command-text.js";

/** A change somebody else made to the record a session's turn is for, not told yet. */
export interface ChangedWork {
  readonly itemId: string;
  readonly revision: number;
  readonly text: string;
}

const who = (party: WorkParty): string => (party.kind === "owner" ? "the owner" : party.agentId);

/** What became of the record, said to the agent whose turn is for it; null when nothing left it. */
function whatBecame(ledger: WorkLedger, itemId: string, agent: WorkAgent): string | null {
  const record = ledger.records.get(itemId)!;
  const by = who(ledger.causedBy.get(itemId) ?? { kind: "owner" });
  if (record.state === "cancelled") return `${by} dropped it; stop working on it.`;
  if (record.state === "aside")
    return `${by} put it aside; stop working on it until it comes back.`;
  if (record.state === "done") return `${by} closed it; nothing more is asked of it.`;
  if (record.stopped !== null) return "the owner stopped it; start nothing more for it.";
  const worker = record.worker.agentId;
  // A turn for a result is its requester's; only the worker's turn loses the work to another.
  if (!sameParty(record.worker, agent) && !sameParty(record.requester, agent))
    return `${by} handed it to ${worker}; leave it to them.`;
  if (!sameParty(record.with, agent)) return `it is with ${who(record.with)} now.`;
  return null;
}

/** The change to tell the session's agent, read from one copy of the ledger. */
export function workChangeOf(
  ledger: WorkLedger,
  sessionDigest: string,
  agent: WorkAgent,
): ChangedWork | null {
  const call = ledger.sessions.get(sessionDigest);
  const record = call === undefined ? undefined : ledger.records.get(call.itemId);
  if (record === undefined || record.revision <= call!.revision) return null;
  const by = ledger.causedBy.get(record.itemId);
  if (by !== undefined && sameParty(by, agent)) return null;
  const what = whatBecame(ledger, record.itemId, agent);
  return what === null
    ? null
    : {
        itemId: record.itemId,
        revision: record.revision,
        text: `Lervo work changed while you work on it:\n${workLine(record, what)}`,
      };
}

interface ToldFile {
  /** By session digest, the last change told: `<itemId>@<revision>`. */
  readonly told: Readonly<Record<string, string>>;
}

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_TOLD = 256;

export function workToldPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "work-told.json");
}

async function readTold(path: string): Promise<Record<string, string>> {
  const file = await readPrivateJsonFile(path, MAX_FILE_BYTES);
  if (file.status !== "read") return {};
  const told = (file.value as Partial<ToldFile> | null)?.told;
  return told !== null && typeof told === "object" ? { ...told } : {};
}

/** True once for each change: the first tool call after it says it, and no later one. */
async function tellOnce(
  path: string,
  sessionDigest: string,
  change: ChangedWork,
): Promise<boolean> {
  const key = `${change.itemId}@${change.revision}`;
  return withPrivateFileLock(path, async () => {
    const told = await readTold(path);
    if (told[sessionDigest] === key) return false;
    delete told[sessionDigest];
    told[sessionDigest] = key;
    const kept = Object.entries(told).slice(-MAX_TOLD);
    await writePrivateJsonFile(path, { schemaVersion: 1, told: Object.fromEntries(kept) });
    return true;
  });
}

/**
 * The line a pre-tool hook adds for the session, or null. Never a tool call's failure: a ledger or
 * file that does not read tells nothing, and the change is still shown with the agent's next turn.
 */
export async function workChangeBeforeTool(input: {
  evidenceRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  agent: SessionAgent | null;
  toldPath?: string;
}): Promise<string | null> {
  const { agent } = input;
  if (agent === null || agent.conversationId === null) return null;
  const self: WorkAgent = {
    kind: "agent",
    agentId: agent.agentId,
    workspaceId: agent.conversationId,
  };
  const digest = providerSessionDigest(input.provider, input.providerSessionId);
  try {
    const storage = await openReadOnlyProjectStorage(input.evidenceRoot);
    let change: ChangedWork | null;
    try {
      change = workChangeOf(readWorkLedger(storage), digest, self);
    } finally {
      await storage.close();
    }
    if (change === null) return null;
    return (await tellOnce(input.toldPath ?? workToldPath(), digest, change)) ? change.text : null;
  } catch {
    return null;
  }
}
