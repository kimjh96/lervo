// Knowledge delivery through terminal hooks (ADR-0687, delivery): reads the owner rules of the
// current authority and the session's delivered set, lets core choose what to deliver, then keeps
// the session's state and records what was selected, loaded, and omitted.
import { lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  KNOWLEDGE_STORE_EMPTY_HOST_NOTICE,
  selectKnowledgeDelivery,
  sha256,
  type KnowledgeDeliveryTrigger,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import {
  knowledgeStoreWritable,
  readDeliverableKnowledgeRules,
  recordKnowledgeDelivery,
  type DeliverableKnowledgeRules,
} from "@lervo/repository-knowledge-runtime";

import { memoryForTrigger, readSessionMemory } from "./terminal-memory-delivery.js";
import {
  MAXIMUM_PENDING_OBSERVATIONS,
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
  type PendingKnowledgeObservation,
  type TerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";

/** Adds a delivery to observe; one that loaded no rule has nothing to observe. */
function withPendingObservation(
  session: TerminalKnowledgeSession,
  input: {
    provider: TerminalIntegrationProvider;
    providerSessionId: string;
    transcriptPath: string;
    pending: PendingKnowledgeObservation;
  },
): TerminalKnowledgeSession {
  if (input.pending.rules.length === 0) return session;
  const earlier =
    session.observation?.transcriptPath === input.transcriptPath ? session.observation.pending : [];
  // The calls of one tool call share its turn digest and transcript position: one delivery.
  const last = earlier.at(-1);
  const merged =
    last !== undefined &&
    last.turnDigest === input.pending.turnDigest &&
    last.transcriptOffset === input.pending.transcriptOffset
      ? [...earlier.slice(0, -1), { ...last, rules: [...last.rules, ...input.pending.rules] }]
      : [...earlier, input.pending];
  return {
    ...session,
    observation: {
      provider: input.provider,
      providerSessionId: input.providerSessionId,
      transcriptPath: input.transcriptPath,
      pending: merged.slice(-MAXIMUM_PENDING_OBSERVATIONS),
    },
  };
}

/** A tool call's effect before its paths are made repository-relative. */
export type TerminalKnowledgeCall =
  | { kind: "session_start" }
  | { kind: "prompt" }
  | { kind: "read" | "write"; paths: readonly string[] }
  | { kind: "action"; action: "commit" | "push" | "merge" | "claim" };

export interface TerminalKnowledgeAnswer {
  decision: "context" | "deny" | "none";
  text: string;
}

const NOTHING: TerminalKnowledgeAnswer = { decision: "none", text: "" };

/** The path with links resolved; one that does not exist yet resolves its nearest existing parent. */
async function realPath(path: string): Promise<string> {
  const found = await realpath(path).catch(() => null);
  if (found !== null) return found;
  const parent = dirname(path);
  return parent === path ? path : join(await realPath(parent), basename(path));
}

function inside(root: string, path: string): string | null {
  const within = relative(root, path);
  return within.startsWith("..") || isAbsolute(within) ? null : within;
}

/**
 * A path relative to the checkout with forward slashes, `/` after a directory, or null outside it.
 * The path is compared as given first, so a link inside the checkout that points elsewhere keeps
 * its place. Only a path outside is compared again with links resolved, as when Claude Code names
 * `/private/tmp/…` for a checkout under `/tmp`.
 */
async function repositoryPath(executionRoot: string, path: string): Promise<string | null> {
  const within =
    inside(executionRoot, path) ?? inside(await realPath(executionRoot), await realPath(path));
  if (within === null) return null;
  // The checkout itself: only a rule for every path covers a search of all of it.
  if (within === "") return "./";
  const portable = within.split(sep).join("/");
  // A link inside the checkout counts as what it points to.
  const stats = await stat(resolve(executionRoot, within)).catch(() => null);
  return stats?.isDirectory() === true ? `${portable}/` : portable;
}

async function trigger(
  executionRoot: string,
  call: TerminalKnowledgeCall,
): Promise<KnowledgeDeliveryTrigger> {
  if (call.kind !== "read" && call.kind !== "write") return call;
  const paths = await Promise.all(call.paths.map((path) => repositoryPath(executionRoot, path)));
  return {
    kind: call.kind,
    paths: paths.filter((path): path is string => path !== null),
  };
}

function header(rules: DeliverableKnowledgeRules): string {
  const line = `Lervo knowledge v${rules.version} (${rules.ruleSetDigest})`;
  if (rules.emptyHost) return `${line}. ${KNOWLEDGE_STORE_EMPTY_HOST_NOTICE}`;
  return rules.authority === "store"
    ? `${line}.`
    : `${line}; owner rules come from this repository's rule files until it moves to the store.`;
}

/**
 * Delivers knowledge for `calls`, in order, within `characterLimit` each, and keeps the session's
 * state. `session` adjusts the state first: it empties it after a compaction, or marks that the
 * session's pre-tool hook ran. A repository with no readable store delivers nothing; the caller's
 * own context still goes out.
 */
export async function deliverTerminalKnowledge(input: {
  evidenceRoot: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  calls: readonly TerminalKnowledgeCall[];
  characterLimit: number;
  /** Names the turn or tool call in the record; only its digest is kept. */
  occasion: string;
  agentId: string | null;
  /** The conversation the agent works in; its own entries rank first at session start. */
  conversationId?: string | null;
  now: Date;
  session?: (current: TerminalKnowledgeSession) => TerminalKnowledgeSession;
  /** The provider transcript, where the observer later checks what reached the model. */
  transcriptPath?: string;
}): Promise<TerminalKnowledgeAnswer> {
  let storage;
  try {
    storage = await openKnowledgeStoreStorage(input.evidenceRoot);
  } catch {
    return NOTHING;
  }
  try {
    const rules = await readDeliverableKnowledgeRules(storage, input.executionRoot);
    const stored = await readTerminalKnowledgeSession(
      input.evidenceRoot,
      input.provider,
      input.providerSessionId,
    );
    let session = input.session?.(stored) ?? stored;
    const versionLine = header(rules);
    // ADR-0693: an agent session also receives its own memory; a failed read delivers rules alone.
    const memory = await readSessionMemory({
      storage,
      evidenceRoot: input.evidenceRoot,
      executionRoot: input.executionRoot,
      agentId: input.agentId,
      now: input.now,
      // Only session start names each wait's state (ADR-0696); a tool call reads no forge.
      checkWaits: input.calls.some((call) => call.kind === "session_start"),
    }).catch(() => null);
    const transcriptOffset =
      input.transcriptPath === undefined
        ? null
        : ((await lstat(input.transcriptPath).catch(() => null))?.size ?? 0);
    const texts: string[] = [];
    let denied = false;
    for (const call of input.calls) {
      const callTrigger = await trigger(input.executionRoot, call);
      const selection = selectKnowledgeDelivery({
        header: versionLine,
        rules: rules.rules,
        trigger: callTrigger,
        actor: { role: null, phase: null },
        session,
        characterLimit: input.characterLimit,
      });
      session = { ...session, ...selection.session };
      // A deny reason carries rules only; memory rides on the next allowed call.
      const remembered =
        memory === null || selection.decision === "deny"
          ? null
          : memoryForTrigger(memory, callTrigger, {
              delivered: session.delivered,
              conversationId: input.conversationId ?? null,
              characterLimit: input.characterLimit - selection.text.length - 2,
            });
      if (remembered !== null)
        session = { ...session, delivered: { ...session.delivered, ...remembered.deliveredText } };
      const memoryText = remembered?.text ?? "";
      if (selection.decision === "none" && memoryText === "") continue;
      denied ||= selection.decision === "deny";
      // One version line per answer, however many calls it covers.
      const ruleText =
        selection.decision === "none"
          ? ""
          : texts.length === 0
            ? selection.text
            : selection.text.slice(versionLine.length).trim();
      texts.push([ruleText, memoryText].filter((text) => text !== "").join("\n\n"));
      const turnDigest = sha256(`${input.providerSessionId}\0${input.occasion}`);
      // A deny reason is not context the hook adds, so only context deliveries wait to be observed.
      if (transcriptOffset !== null && selection.decision === "context")
        session = withPendingObservation(session, {
          provider: input.provider,
          providerSessionId: input.providerSessionId,
          transcriptPath: input.transcriptPath!,
          pending: {
            turnDigest,
            version: rules.version,
            transcriptOffset,
            rules: rules.rules
              .filter((rule) => selection.loadedRuleIds.includes(rule.ruleId))
              .map((rule) => ({ ruleId: rule.ruleId, contentHash: rule.contentHash })),
          },
        });
      const memoryChosen = (remembered?.selectedMemoryIds.length ?? 0) > 0;
      if ((selection.selectedRuleIds.length > 0 || memoryChosen) && knowledgeStoreWritable(storage))
        recordKnowledgeDelivery(
          storage,
          {
            sessionDigest: sha256(input.providerSessionId),
            agentId: input.agentId,
            adapter: input.provider,
            turnDigest,
            version: rules.version,
            trigger:
              call.kind === "session_start" || call.kind === "prompt" ? call.kind : "tool_call",
            decision: selection.decision === "deny" ? "deny" : "context",
            selectedRuleIds: selection.selectedRuleIds,
            loadedRuleIds: selection.loadedRuleIds,
            omittedRules: selection.omittedRules,
            outputCharacters: selection.text.length + memoryText.length,
            ...(remembered === null || !memoryChosen
              ? {}
              : {
                  memory: {
                    selectedMemoryIds: remembered.selectedMemoryIds,
                    loadedMemory: remembered.loadedMemory,
                    omittedMemory: remembered.omittedMemory,
                  },
                }),
          },
          input.now,
        );
    }
    if (session !== stored)
      await writeTerminalKnowledgeSession(
        input.evidenceRoot,
        input.provider,
        input.providerSessionId,
        session,
      );
    if (texts.length === 0) return NOTHING;
    return {
      decision: denied ? "deny" : "context",
      text: texts.filter((text) => text !== "").join("\n\n"),
    };
  } finally {
    await storage.close();
  }
}
