// Where a turn's rule checks are kept and recorded (pli_c15a8772). They never share the session's
// state file, which several processes rewrite whole: each checked or unchecked write appends one
// line to the session's running turn file, a `Stop` or the next prompt renames that file to an
// ended one, and the observer that runs after a `Stop` records each ended file as
// `knowledge.turn.rules_checked` and removes it. An append and a rename lose no other writer's
// line, so a hook of the next turn, a hook past its deadline, and the observer cannot undo each
// other.
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { basename, resolve } from "node:path";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  type KnowledgeDeliveryTrigger,
  type KnowledgeRuleProfile,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import {
  recordKnowledgeTurnRulesChecked,
  turnRulesCheckedWritable,
  type KnowledgeTurnRulesChecked,
} from "@lervo/repository-knowledge-runtime";

import type { WritesUnderRules } from "./terminal-held-rules.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import {
  emptiedKnowledgeSession,
  filesLastWritten,
  knowledgeDeliveryStateDirectory,
  knowledgeSessionKey,
  readTerminalKnowledgeSession,
  subagentKnowledgeKeys,
  writeTerminalKnowledgeSession,
  type TerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import {
  checkedWriteLine,
  endedTurnRecord,
  foundWriteLines,
  parseTurnWriteLine,
  uncheckedWriteLine,
  type TurnWriteLine,
} from "./terminal-turn-rules.js";

/** A running turn file stops growing here; later writes of that turn count nothing. */
export const MAXIMUM_TURN_FILE_BYTES = 1024 * 1024;
/**
 * Running turns kept at once. A session that never sends another `Stop` or prompt, such as one
 * closed in the middle of a turn, would keep its file forever; past this bound the least recently
 * written are ended as `abandoned`, so they are recorded and the files stay bounded.
 */
export const MAXIMUM_RUNNING_TURNS = 64;
/** Ended turns that wait for the observer; older ones are removed unrecorded. */
export const MAXIMUM_ENDED_TURNS = 64;

const RUNNING = /^running-([a-f0-9]{32})\.jsonl$/u;
const ENDED = /^ended-\d{15}-[a-f0-9]{32}-[a-f0-9]{8}-(stop|next_prompt|abandoned)\.jsonl$/u;

async function turnDirectory(root: string, create: boolean): Promise<string | null> {
  const parent = await knowledgeDeliveryStateDirectory(root, create);
  if (parent === null) return null;
  const directory = resolve(parent, "turns");
  if (create)
    await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
  const stats = await lstat(directory).catch(() => null);
  if (stats === null) return null;
  if (!stats.isDirectory() || stats.isSymbolicLink())
    throw new Error("Unsafe knowledge turn state directory.");
  return directory;
}

const runningName = (key: string) => `running-${key}.jsonl`;

/** Appends one line to the session's running turn, unless the file reached its bound. */
export async function appendTurnWriteLine(
  root: string,
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
  line: TurnWriteLine | null,
): Promise<void> {
  if (line === null) return;
  const directory = (await turnDirectory(root, true))!;
  const name = runningName(knowledgeSessionKey(provider, providerSessionId));
  const path = resolve(directory, name);
  const starts = (await lstat(path).catch(() => null)) === null;
  const handle = await open(
    path,
    constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    if ((await handle.stat()).size >= MAXIMUM_TURN_FILE_BYTES) return;
    // One write per line, so lines of concurrent hooks never interleave.
    await handle.write(`${JSON.stringify(line)}\n`);
  } finally {
    await handle.close();
  }
  if (starts) await abandonIdleTurns(directory, name, new Date(line.at));
}

/** Ends the least recently written running turns beyond `MAXIMUM_RUNNING_TURNS`, except `keep`. */
async function abandonIdleTurns(directory: string, keep: string, now: Date): Promise<void> {
  const running = (await readdir(directory)).filter((name) => RUNNING.test(name));
  if (running.length <= MAXIMUM_RUNNING_TURNS) return;
  const dated = await Promise.all(
    running
      .filter((name) => name !== keep)
      .map(async (name) => ({
        name,
        modifiedAt: (await lstat(resolve(directory, name)).catch(() => null))?.mtimeMs ?? 0,
      })),
  );
  dated.sort((left, right) => left.modifiedAt - right.modifiedAt);
  for (const { name } of dated.slice(0, running.length - MAXIMUM_RUNNING_TURNS))
    await endRunningFile(directory, RUNNING.exec(name)![1]!, "abandoned", now);
}

/** Renames one running turn file to an ended one; false when it was already gone. */
async function endRunningFile(
  directory: string,
  key: string,
  endedBy: KnowledgeTurnRulesChecked["endedBy"],
  now: Date,
): Promise<boolean> {
  const nonce = Math.floor(Math.random() * 0x1_0000_0000)
    .toString(16)
    .padStart(8, "0");
  const time = String(now.getTime()).padStart(15, "0");
  try {
    await rename(
      resolve(directory, runningName(key)),
      resolve(directory, `ended-${time}-${key}-${nonce}-${endedBy}.jsonl`),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  const waiting = (await readdir(directory)).filter((name) => ENDED.test(name)).sort();
  for (const name of waiting.slice(0, Math.max(0, waiting.length - MAXIMUM_ENDED_TURNS)))
    await rm(resolve(directory, name), { force: true });
  return true;
}

/**
 * Appends the writes one answered call accounts for. Its own are judged against `judged.delivered`,
 * the set before this call's answer, since the call was written before the model read the answer;
 * those `found` in the checkout against what the session held when each was written (ADR-0908).
 * `uncheckedCommit` counts one more, for a commit of files Lervo could not look at. A call that ran
 * without a check is counted by `countUncheckedWrites`. A line that cannot be written is lost.
 */
export async function appendCallWrites(
  input: {
    evidenceRoot: string;
    provider: TerminalIntegrationProvider;
    providerSessionId: string;
    agentId: string | null;
    now: Date;
  },
  judged: {
    rules: readonly KnowledgeRuleProfile[];
    version: number;
    triggers: readonly KnowledgeDeliveryTrigger[];
    delivered: Readonly<Record<string, string>>;
    found: readonly WritesUnderRules[];
    uncheckedCommit: boolean;
  },
): Promise<void> {
  const lines = [
    checkedWriteLine({ ...input, ...judged, adapter: input.provider }),
    ...foundWriteLines({ ...input, ...judged, adapter: input.provider }),
    judged.uncheckedCommit ? oneUncheckedWrite(input) : null,
  ];
  for (const line of lines)
    await appendTurnWriteLine(
      input.evidenceRoot,
      input.provider,
      input.providerSessionId,
      line,
    ).catch(() => undefined);
}

const oneUncheckedWrite = (input: {
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  now: Date;
}) => uncheckedWriteLine({ ...input, adapter: input.provider, calls: [{ kind: "write" }] });

/**
 * Ends the session's running turn, if it wrote: its file is renamed, so a later write starts the
 * next turn. A hook that opened the file just before keeps its line in the ended turn.
 */
export async function endTurnRuleChecks(input: {
  evidenceRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  endedBy: KnowledgeTurnRulesChecked["endedBy"];
  now: Date;
}): Promise<void> {
  const directory = await turnDirectory(input.evidenceRoot, false);
  if (directory === null) return;
  const key = knowledgeSessionKey(input.provider, input.providerSessionId);
  await endRunningFile(directory, key, input.endedBy, input.now);
}

/**
 * A context's state once its turn ended, and what the turn left in it. With `remembers`, the files
 * of its last turn that wrote stay, with an earlier turn's whose rules are still due, so an
 * emptied context gets their rules back (ADR-1054).
 */
function withoutTurnFields(
  state: TerminalKnowledgeSession,
  remembers: boolean,
): {
  next: TerminalKnowledgeSession;
  /** Whether a command may have written files that no look accounted for. */
  uncounted: boolean;
  changed: boolean;
} {
  const lastWrittenPaths = remembers ? filesLastWritten(state) : undefined;
  const {
    writtenPaths,
    lastWrittenPaths: _older,
    everyReplyRecorded,
    unprovenWrites,
    committedElsewhere,
    heldBefore: _goesWithUnproven,
    writtenRulesDue,
    ...rest
  } = state;
  const uncounted = unprovenWrites !== undefined || committedElsewhere !== undefined;
  const stillDue = writtenRulesDue === true && lastWrittenPaths !== undefined;
  const next = {
    ...rest,
    ...(lastWrittenPaths === undefined ? {} : { lastWrittenPaths }),
    ...(stillDue ? { writtenRulesDue: true as const } : {}),
  };
  const ended = [writtenPaths, everyReplyRecorded, stillDue ? undefined : writtenRulesDue];
  return { next, uncounted, changed: uncounted || ended.some((field) => field !== undefined) };
}

/**
 * Ends the turn in the state of each of the session's subagents, and says how many left writes no
 * look accounted for.
 */
async function endSubagentTurns(input: {
  evidenceRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  reset: boolean;
}): Promise<number> {
  const { evidenceRoot, provider, providerSessionId } = input;
  let uncounted = 0;
  for (const key of await subagentKnowledgeKeys(evidenceRoot, provider, providerSessionId)) {
    const ended = withoutTurnFields(
      await readTerminalKnowledgeSession(evidenceRoot, provider, providerSessionId, key),
      !input.reset,
    );
    if (ended.uncounted) uncounted += 1;
    if (ended.changed)
      await writeTerminalKnowledgeSession(
        evidenceRoot,
        provider,
        providerSessionId,
        ended.next,
        key,
      );
  }
  return uncounted;
}

/**
 * A prompt of a session whose pre-tool hook ran starts a turn: a turn whose Stop never ran ends
 * here, and the paths a change lists are only the ones this turn writes. With `reset`, a provider
 * with no observable compaction starts the prompt from an empty delivered set, and its tool calls
 * bring the rules again; it remembers no earlier turn's files, whose rules every prompt would then
 * bring back. Files a command of the ended turn may have written, which no look accounted
 * for, count as one unchecked write of that turn (ADR-0886), and one for each subagent that left
 * some (ADR-0941).
 */
export async function startPromptTurn(input: {
  evidenceRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  current: TerminalKnowledgeSession;
  reset: boolean;
  now: Date;
}): Promise<void> {
  const { next, uncounted, changed } = withoutTurnFields(input.current, !input.reset);
  const contexts = (uncounted ? 1 : 0) + (await endSubagentTurns(input).catch(() => 0));
  for (let context = 0; context < contexts; context += 1)
    await appendTurnWriteLine(
      input.evidenceRoot,
      input.provider,
      input.providerSessionId,
      oneUncheckedWrite(input),
    ).catch(() => undefined);
  await endTurnRuleChecks({ ...input, endedBy: "next_prompt" }).catch(() => undefined);
  if (!changed && !input.reset) return;
  await writeTerminalKnowledgeSession(
    input.evidenceRoot,
    input.provider,
    input.providerSessionId,
    input.reset ? emptiedKnowledgeSession(next, input.now) : next,
  );
}

/** How long counting a write that ran unchecked may add to a hook that already ran out. */
const UNCHECKED_WRITE_MS = 1_000;

/**
 * Counts each write of a call the pre-tool hook let run without finishing its check (owner rule
 * `rule_71ba2fb394f82b0827829cd2`). A count that cannot be written in time is lost, and the turn's
 * record then shows fewer unchecked writes than ran.
 */
export async function countUncheckedWrites(input: {
  workingDirectory: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  calls: readonly TerminalKnowledgeCall[];
  now: Date;
}): Promise<void> {
  const line = uncheckedWriteLine({ ...input, adapter: input.provider });
  if (line === null) return;
  await withinTerminalDeadline(
    performance.now() + UNCHECKED_WRITE_MS,
    "unchecked_write",
    async () => {
      const { evidenceRoot } = await resolveTerminalRoots(input.workingDirectory);
      await appendTurnWriteLine(evidenceRoot, input.provider, input.providerSessionId, line);
    },
  ).catch(() => undefined);
}

/**
 * The rules the session's running turn's writes selected so far (ADR-0738): every rule a checked
 * write line names, whatever the session held of it. None when the turn wrote nothing checked.
 */
export async function runningTurnRuleIds(
  root: string,
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
): Promise<string[]> {
  const directory = await turnDirectory(root, false);
  if (directory === null) return [];
  const lines = await endedTurnLines(
    resolve(directory, runningName(knowledgeSessionKey(provider, providerSessionId))),
  );
  return [...new Set(lines.flatMap((line) => ("rules" in line ? Object.keys(line.rules) : [])))];
}

/** The ended turn files waiting for the observer, oldest first. */
export async function listEndedTurns(root: string): Promise<string[]> {
  const directory = await turnDirectory(root, false);
  if (directory === null) return [];
  return (await readdir(directory))
    .filter((name) => ENDED.test(name))
    .sort()
    .map((name) => resolve(directory, name));
}

/** An ended turn's lines; a line that does not read counts nothing. */
async function endedTurnLines(path: string): Promise<TurnWriteLine[]> {
  const stats = await lstat(path).catch(() => null);
  if (stats === null || !stats.isFile() || stats.size > 2 * MAXIMUM_TURN_FILE_BYTES) return [];
  return (await readFile(path, "utf8")).split("\n").flatMap((text) => {
    const line = text === "" ? null : parseTurnWriteLine(text);
    return line === null ? [] : [line];
  });
}

/**
 * Records every ended turn of this checkout's sessions and removes its file. Below writer schema
 * 23 nothing records it, so ended turns are removed unrecorded: the record starts once the
 * repository selects 23. A turn recorded again is the same event.
 */
export async function recordEndedTurnRuleChecks(
  storage: KnowledgeStoreStorage,
  evidenceRoot: string,
  now: Date,
): Promise<number> {
  const writable = turnRulesCheckedWritable(storage);
  let recorded = 0;
  for (const path of await listEndedTurns(evidenceRoot)) {
    const endedBy = ENDED.exec(basename(path))![1] as KnowledgeTurnRulesChecked["endedBy"];
    const record = writable ? endedTurnRecord(await endedTurnLines(path), endedBy) : null;
    if (record !== null) {
      recordKnowledgeTurnRulesChecked(storage, record, now);
      recorded += 1;
    }
    await rm(path, { force: true });
  }
  return recorded;
}
