// Knowledge delivery through terminal hooks (ADR-0687, delivery): reads the owner rules of the
// current authority and the session's delivered set, lets core choose what to deliver, then keeps
// the session's state and records what was selected, loaded, and omitted.
import { lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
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
  type KnowledgeDeliveryRecord,
} from "@lervo/repository-knowledge-runtime";

import type { KnowledgeVersionVerification } from "./knowledge-action-gate.js";
import { knowledgeVersionLine } from "./knowledge-version-line.js";
import {
  enforceBeforeToolCall,
  retainDeliveredRuleTexts,
  withSessionEnforcementState,
} from "./terminal-knowledge-enforcement.js";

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

/** What the hook knows about the session's enforcement; only the pre-tool hook passes it. */
export interface TerminalKnowledgeEnforcementInput {
  /** The agent the session's hosted launch names; null holds nothing (`unmanaged`). */
  agentId: string | null;
  versionVerification: KnowledgeVersionVerification;
  /**
   * Whether the hook still answers with this delivery; once its deadline passed, a check it makes
   * is not recorded, since the action ran unchecked and is recorded as `failed_open` instead.
   */
  answering: () => boolean;
}

/**
 * Delivers knowledge for `calls`, in order, within `characterLimit` each, and keeps the session's
 * state. `session` adjusts the state first: it empties it after a compaction, or marks that the
 * session's pre-tool hook ran. With `enforcement`, the pre-tool hook's, a consequential action the
 * session has not acknowledged the rules for is held, and an unacknowledged change is told once
 * before the call's own rules. A repository with no readable store delivers nothing; the caller's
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
  now: Date;
  session?: (current: TerminalKnowledgeSession) => TerminalKnowledgeSession;
  /** The provider transcript, where the observer later checks what reached the model. */
  transcriptPath?: string;
  enforcement?: TerminalKnowledgeEnforcementInput;
}): Promise<TerminalKnowledgeAnswer> {
  let storage;
  try {
    storage = await openKnowledgeStoreStorage(input.evidenceRoot);
  } catch {
    return NOTHING;
  }
  try {
    const rules = await readDeliverableKnowledgeRules(
      storage,
      input.executionRoot,
      sha256(input.providerSessionId),
    );
    const stored = await readTerminalKnowledgeSession(
      input.evidenceRoot,
      input.provider,
      input.providerSessionId,
    );
    const triggers = await Promise.all(
      input.calls.map((call) => trigger(input.executionRoot, call)),
    );
    let session = withSessionEnforcementState(input.session?.(stored) ?? stored, rules, triggers);
    const record = recorder(storage, rules, input);
    const texts: string[] = [];
    let denied = false;
    if (input.enforcement !== undefined) {
      const enforced = await enforceBeforeToolCall({
        storage,
        rules,
        session,
        triggers,
        agentId: input.enforcement.agentId,
        providerSessionId: input.providerSessionId,
        executionRoot: input.executionRoot,
        characterLimit: input.characterLimit,
        versionVerification: input.enforcement.versionVerification,
        answering: input.enforcement.answering,
        now: input.now,
      });
      session = enforced.session;
      const told = enforced.held ?? enforced.change;
      if (told !== null) {
        texts.push(told.text);
        session = await record({
          session,
          trigger: enforced.held === null ? "tool_call" : "gate",
          decision: enforced.held === null ? "context" : "deny",
          loadedRuleIds: told.shownRuleIds,
          selectedRuleIds: told.shownRuleIds,
          omittedRules: [],
          outputCharacters: told.text.length,
        });
      }
      denied = enforced.held !== null;
    }
    const versionLine = knowledgeVersionLine(rules);
    // A held action's reason is the whole answer: the session reads the change, acknowledges, and
    // repeats the call, which then brings the action's rules.
    for (const [index, call] of (denied ? [] : input.calls).entries()) {
      const selection = selectKnowledgeDelivery({
        header: versionLine,
        rules: rules.rules,
        trigger: triggers[index]!,
        actor: { role: null, phase: null },
        session,
        characterLimit: input.characterLimit,
      });
      session = { ...session, ...selection.session };
      if (selection.decision === "none") continue;
      denied ||= selection.decision === "deny";
      // One version line per answer, however many calls it covers.
      texts.push(
        texts.length === 0 ? selection.text : selection.text.slice(versionLine.length).trim(),
      );
      if (selection.selectedRuleIds.length > 0)
        session = await record({
          session,
          trigger:
            call.kind === "session_start" || call.kind === "prompt" ? call.kind : "tool_call",
          decision: selection.decision === "deny" ? "deny" : "context",
          selectedRuleIds: selection.selectedRuleIds,
          loadedRuleIds: selection.loadedRuleIds,
          omittedRules: selection.omittedRules,
          outputCharacters: selection.text.length,
        });
    }
    if (JSON.stringify(session) !== JSON.stringify(stored))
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

/** One delivery as `knowledge.delivery.recorded` keeps it, before its session digests are added. */
type TerminalDeliveryRecord = Pick<
  KnowledgeDeliveryRecord,
  "trigger" | "decision" | "selectedRuleIds" | "loadedRuleIds" | "omittedRules" | "outputCharacters"
> & { session: TerminalKnowledgeSession };

/**
 * Records one delivery that selected rules, keeps each loaded rule file's text where a later change
 * can show it, and queues a context delivery to observe. A deny reason is not context the hook
 * adds, so only context deliveries wait to be observed.
 */
function recorder(
  storage: KnowledgeStoreStorage,
  rules: DeliverableKnowledgeRules,
  input: {
    provider: TerminalIntegrationProvider;
    providerSessionId: string;
    occasion: string;
    agentId: string | null;
    now: Date;
    transcriptPath?: string;
  },
): (delivery: TerminalDeliveryRecord) => Promise<TerminalKnowledgeSession> {
  const turnDigest = sha256(`${input.providerSessionId}\0${input.occasion}`);
  const transcriptOffset =
    input.transcriptPath === undefined
      ? Promise.resolve(null)
      : lstat(input.transcriptPath).then(
          (stats) => stats.size,
          () => 0,
        );
  return async ({ session, ...delivery }) => {
    if (delivery.selectedRuleIds.length === 0) return session;
    await retainDeliveredRuleTexts(storage, rules, delivery.loadedRuleIds).catch(() => undefined);
    if (knowledgeStoreWritable(storage))
      recordKnowledgeDelivery(
        storage,
        {
          ...delivery,
          sessionDigest: sha256(input.providerSessionId),
          agentId: input.agentId,
          adapter: input.provider,
          turnDigest,
          version: rules.version,
        },
        input.now,
      );
    const offset = await transcriptOffset;
    if (offset === null || delivery.decision !== "context") return session;
    return withPendingObservation(session, {
      provider: input.provider,
      providerSessionId: input.providerSessionId,
      transcriptPath: input.transcriptPath!,
      pending: {
        turnDigest,
        version: rules.version,
        transcriptOffset: offset,
        rules: rules.rules
          .filter((rule) => delivery.loadedRuleIds.includes(rule.ruleId))
          .map((rule) => ({ ruleId: rule.ruleId, contentHash: rule.contentHash })),
      },
    });
  };
}
