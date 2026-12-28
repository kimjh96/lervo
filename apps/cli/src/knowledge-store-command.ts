import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { agentMemoryItemId, sha256 } from "@lervo/repository-knowledge";
import {
  acknowledgeKnowledge,
  listKnowledgeRules,
  listKnowledgeSkills,
  measureKnowledgeStoreUse,
  readDeliverableKnowledgeRules,
  restoreKnowledgeRule,
  restoreKnowledgeRuleTextFromBackup,
  withdrawKnowledgeRuleScope,
  readKnowledgeAliases,
  readKnowledgeRule,
  type KnowledgeRuleRestorer,
  readKnowledgeSkill,
  readRuleSource,
} from "@lervo/repository-knowledge-runtime";

import { CommandFailure, CommandUsageError, writeCommandError } from "./command-error-output.js";
import { knowledgeCommandIdentity, launchedKnowledgeAgent } from "./knowledge-session-identity.js";
import { PROVIDER_SESSION_VARIABLES } from "./terminal-open-turns.js";
import {
  formatKnowledgeRule,
  formatKnowledgeRuleAudit,
  formatKnowledgeRules,
  formatKnowledgeSkills,
  formatKnowledgeUse,
} from "./knowledge-store-format.js";
import { terminalConfirmation, type TerminalConfirmation } from "./terminal-confirmation.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

export const knowledgeStoreUsage = [
  "  lervo knowledge rules [show <rule-id|former-path> | usage | derive <rule-id> --provider <codex|claude> | restore <rule-id> [--scope | --text-from-backup <plan-id>] [--evidence <evt_…|sha256:…>...]] [--root <path>] [--json]",
  "  lervo knowledge skills [show <name>] [--root <path>] [--json]",
  "  lervo knowledge ack --version <n> [--applied <rule-id>...] [--applied-memory <memory-id|subject>...] [--session <provider-session-id>] [--agent <agent-id>] [--root <path>] [--json]",
].join("\n");

const AGENT_ID = /^agt_[a-f0-9]{24}$/u;

class KnowledgeStoreUsageError extends CommandUsageError {}

/**
 * Who `rules restore` is recorded as (rule lifecycle, "Restore"). By default the restore is Lervo's
 * and must name its evidence. It is the owner's only when a person at an interactive terminal
 * answers `yes` to the confirmation; no environment variable decides it, because an agent can run
 * in a session without the variables Lervo knows, and no flag skips the question.
 */
async function knowledgeRuleRestorer(
  ruleId: string,
  evidence: readonly string[],
  confirm: TerminalConfirmation,
  what = "to active",
): Promise<KnowledgeRuleRestorer> {
  if (evidence.length > 0) return { by: "lervo", evidenceRefs: evidence };
  const answer = await confirm(
    `Restore owner rule ${ruleId} ${what}, recorded as your own decision? Type yes to confirm: `,
  );
  if (answer === null)
    throw new KnowledgeStoreUsageError(
      "Without an interactive terminal, a restore is recorded as Lervo and needs its evidence: name it with --evidence <evt_…|sha256:…>, such as the digest of the owner turn that asked for it. Nothing was changed.",
    );
  if (!answer)
    throw new KnowledgeStoreUsageError("The restore was not confirmed. Nothing was changed.");
  return { by: "owner" };
}

/**
 * The session and agent an acknowledgement is for. A session named with `--session` is looked up
 * under each provider; otherwise the command's own provider session is, through the same resolver
 * the gate uses, so a session nested in another is found and `LERVO_AGENT_ID` alone names no one.
 * `--agent` names the agent outright. Only the session's sha256 is recorded.
 */
async function acknowledgingSession(
  explicit: { session: string | undefined; agent: string | undefined },
  environment: NodeJS.ProcessEnv,
): Promise<{ sessionId: string | undefined; agentId: string | null; unreadable: boolean }> {
  if (explicit.session !== undefined) {
    let agentId = explicit.agent ?? null;
    for (const provider of ["claude", "codex"] as const)
      agentId ??= await launchedKnowledgeAgent(provider, explicit.session, environment);
    return { sessionId: explicit.session, agentId, unreadable: false };
  }
  const found = await knowledgeCommandIdentity(environment);
  if (found.status === "agent")
    return {
      sessionId: found.providerSessionId,
      agentId: explicit.agent ?? found.agentId,
      unreadable: false,
    };
  // No record names the agent; with `--agent`, the one session the environment names is the one.
  const named = PROVIDER_SESSION_VARIABLES.flatMap(([, variable]) =>
    environment[variable] === undefined || environment[variable] === ""
      ? []
      : [environment[variable]],
  );
  return {
    sessionId: named.length === 1 ? named[0] : undefined,
    agentId: explicit.agent ?? null,
    unreadable: found.status === "unreadable",
  };
}

async function withStorage<T>(
  io: CliIo,
  root: string | undefined,
  action: (input: {
    storage: Awaited<ReturnType<typeof openKnowledgeStoreStorage>>;
    executionRoot: string;
    evidenceRoot: string;
  }) => Promise<T>,
): Promise<T> {
  // ADR-0687: the store is the project's, under the Lervo home, so every checkout reads one version.
  const roots = await resolveCommandRoots(resolve(io.cwd, root ?? "."));
  const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
  try {
    return await action({
      storage,
      executionRoot: roots.executionRoot,
      evidenceRoot: roots.evidenceRoot,
    });
  } finally {
    await storage.close();
  }
}

/** `lervo knowledge rules [show <rule-id>]`: the owner rules readers use now, with the version. */
export async function runKnowledgeRules(
  args: string[],
  io: CliIo,
  confirm: TerminalConfirmation = terminalConfirmation,
): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values, positionals } = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        root: { type: "string" },
        json: { type: "boolean" },
        evidence: { type: "string", multiple: true },
        scope: { type: "boolean" },
        "text-from-backup": { type: "string" },
      },
    });
    const [action, ruleId] = positionals;
    if (action === undefined && positionals.length === 0) {
      const listing = await withStorage(io, values.root, (input) =>
        listKnowledgeRules(input.storage, input.executionRoot),
      );
      io.stdout(
        json
          ? `${JSON.stringify({ schemaVersion: 1, ...listing }, null, 2)}\n`
          : formatKnowledgeRules(listing),
      );
      return 0;
    }
    if (action === "audit" && positionals.length === 1) {
      // Reads only: which rules this Mac keeps a source for, and by whom each sentence was said.
      const audit = await withStorage(io, values.root, async (input) => {
        const listing = await listKnowledgeRules(input.storage, input.executionRoot);
        return Promise.all(
          listing.rules.map(async (rule) => ({
            ruleId: rule.ruleId,
            title: rule.title,
            source: await readRuleSource(input.evidenceRoot, rule.ruleId),
          })),
        );
      });
      io.stdout(
        json
          ? `${JSON.stringify({ schemaVersion: 1, rules: audit }, null, 2)}\n`
          : formatKnowledgeRuleAudit(audit),
      );
      return 0;
    }
    if (action === "usage" && positionals.length === 1) {
      const use = await withStorage(io, values.root, async (input) =>
        measureKnowledgeStoreUse(input.storage),
      );
      io.stdout(
        json
          ? `${JSON.stringify({ schemaVersion: 1, ...use }, null, 2)}\n`
          : formatKnowledgeUse(use),
      );
      return 0;
    }
    const backupPlan = values["text-from-backup"];
    if (action === "restore" && ruleId !== undefined && positionals.length === 2 && backupPlan) {
      // ADR-0708: the text half of a move's undo. The rule's backed-up bytes from that plan are
      // stated again, only from a backup the check finds whole.
      const restorer = await knowledgeRuleRestorer(
        ruleId,
        values.evidence ?? [],
        confirm,
        `to its text backed up by plan ${backupPlan}`,
      );
      const restored = await withStorage(io, values.root, (input) =>
        restoreKnowledgeRuleTextFromBackup(input.storage, { ruleId, planId: backupPlan, restorer }),
      );
      io.stdout(
        json
          ? `${JSON.stringify({ schemaVersion: 1, ruleId, planId: backupPlan, version: restored?.version ?? null }, null, 2)}\n`
          : `Owner rule ${ruleId} holds its backed-up text from plan ${backupPlan}${restored === null ? " already" : ` again (Lervo knowledge v${restored.version})`}.\n`,
      );
      return 0;
    }
    if (action === "restore" && ruleId !== undefined && positionals.length === 2 && values.scope) {
      // Takes a derived scope back: the rule applies where its text says, repository-wide when it
      // names nothing, and the resident does not derive its text again (rule lifecycle, "Deriving
      // scope").
      const restorer = await knowledgeRuleRestorer(ruleId, values.evidence ?? [], confirm);
      const withdrawn = await withStorage(io, values.root, (input) =>
        withdrawKnowledgeRuleScope(input.storage, { ruleId, restorer }),
      );
      io.stdout(
        json
          ? `${JSON.stringify({ schemaVersion: 1, ruleId, version: withdrawn?.version ?? null, scope: "stated" }, null, 2)}\n`
          : `Took back owner rule ${ruleId}'s derived scope; it applies where its text says${withdrawn === null ? " already" : ` (Lervo knowledge v${withdrawn.version})`}.\n`,
      );
      return 0;
    }
    if (action === "restore" && ruleId !== undefined && positionals.length === 2) {
      // Undoes a lifecycle change: the rule is active again, its text unchanged.
      const restorer = await knowledgeRuleRestorer(ruleId, values.evidence ?? [], confirm);
      const restored = await withStorage(io, values.root, (input) =>
        restoreKnowledgeRule(input.storage, { ruleId, restorer }),
      );
      io.stdout(
        json
          ? `${JSON.stringify({ schemaVersion: 1, ruleId, version: restored.version, state: restored.profile.state }, null, 2)}\n`
          : `Restored owner rule ${ruleId}; it is active again (Lervo knowledge v${restored.version}).\n`,
      );
      return 0;
    }
    if (action !== "show" || ruleId === undefined || positionals.length !== 2)
      throw new KnowledgeStoreUsageError(
        `Specify \`rules\`, \`rules show <rule-id>\`, \`rules audit\`, \`rules usage\`, \`rules derive <rule-id> --provider <codex|claude>\`, or \`rules restore <rule-id> [--scope | --text-from-backup <plan-id>]\`.`,
      );
    // Old events and epochs name a rule by the path it had before it moved to the store.
    const { resolvedId, rule, source } = await withStorage(io, values.root, async (input) => {
      const resolvedId = ruleId.includes("/")
        ? ((await readKnowledgeAliases(input.storage)).get(ruleId) ?? ruleId)
        : ruleId;
      return {
        resolvedId,
        rule: await readKnowledgeRule(input.storage, input.executionRoot, resolvedId),
        source: await readRuleSource(input.evidenceRoot, resolvedId),
      };
    });
    if (rule === null)
      throw new CommandFailure(
        "knowledge_rule_missing",
        `No owner rule ${ruleId} exists. List them with \`lervo knowledge rules\`.`,
      );
    io.stdout(
      json
        ? `${JSON.stringify({ schemaVersion: 1, ruleId: resolvedId, ...rule, source }, null, 2)}\n`
        : formatKnowledgeRule(rule, source),
    );
    return 0;
  } catch (error) {
    return fail(io, error, json);
  }
}

/** `lervo knowledge skills [show <name>]`: the index of learned skills, or one skill in full. */
export async function runKnowledgeSkills(args: string[], io: CliIo): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values, positionals } = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        root: { type: "string" },
        json: { type: "boolean" },
      },
    });
    const [action, name] = positionals;
    if (positionals.length === 0) {
      const listing = await withStorage(io, values.root, (input) =>
        listKnowledgeSkills(input.storage),
      );
      io.stdout(
        json
          ? `${JSON.stringify({ schemaVersion: 1, ...listing }, null, 2)}\n`
          : formatKnowledgeSkills(listing),
      );
      return 0;
    }
    if (action !== "show" || name === undefined || positionals.length !== 2)
      throw new KnowledgeStoreUsageError(`Specify \`skills\` or \`skills show <name>\`.`);
    const text = await withStorage(io, values.root, (input) =>
      readKnowledgeSkill(input.storage, name),
    );
    if (text === null)
      throw new CommandFailure(
        "knowledge_skill_missing",
        `The store has no learned skill named ${name}. List them with \`lervo knowledge skills\`.`,
      );
    io.stdout(json ? `${JSON.stringify({ schemaVersion: 1, name, text }, null, 2)}\n` : text);
    return 0;
  } catch (error) {
    return fail(io, error, json);
  }
}

/**
 * `lervo knowledge ack --version <n>`: records that this agent session saw version `n`, so the
 * consequential-action gate stops holding it. A person never needs this; only agent sessions are
 * held.
 */
export async function runKnowledgeAck(
  args: string[],
  io: CliIo,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values, positionals } = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        root: { type: "string" },
        json: { type: "boolean" },
        version: { type: "string" },
        applied: { type: "string", multiple: true },
        "applied-memory": { type: "string", multiple: true },
        session: { type: "string" },
        agent: { type: "string" },
      },
    });
    if (positionals.length !== 0 || typeof values.version !== "string")
      throw new KnowledgeStoreUsageError("`ack` takes --version and no positional argument.");
    const version = Number(values.version);
    if (!/^\d+$/u.test(values.version) || !Number.isSafeInteger(version))
      throw new KnowledgeStoreUsageError("--version is a store version number, such as 3.");
    const { sessionId, agentId, unreadable } = await acknowledgingSession(
      { session: values.session, agent: values.agent },
      environment,
    );
    if (unreadable && (sessionId === undefined || agentId === null))
      throw new KnowledgeStoreUsageError(
        "Lervo could not read the launch records that name this session's agent; pass --session and --agent.",
      );
    if (agentId === null || !AGENT_ID.test(agentId))
      throw new KnowledgeStoreUsageError(
        "Only an agent session acknowledges a version; pass --agent or run it from the agent's session.",
      );
    if (sessionId === undefined || sessionId.trim() === "")
      throw new KnowledgeStoreUsageError(
        "This provider does not name its session; pass --session with the provider session id.",
      );
    const acknowledged = await withStorage(io, values.root, async (input) => {
      // While the repository holds its rules, the session acknowledges its checkout's rule files.
      const checkout = await readDeliverableKnowledgeRules(input.storage, input.executionRoot);
      return acknowledgeKnowledge(input.storage, {
        sessionDigest: sha256(sessionId),
        agentId,
        version,
        appliedRuleIds: values.applied ?? [],
        // Delivered lines name subjects, so a subject names the acknowledging agent's own entry.
        appliedMemoryIds: (values["applied-memory"] ?? []).map((applied) =>
          applied.startsWith("memory_") ? applied : agentMemoryItemId(agentId, applied),
        ),
        checkoutRuleSetDigest: checkout.ruleSetDigest,
        checkoutRules: [
          ...checkout.rules.map(({ ruleId, state }) => ({ ruleId, state })),
          ...checkout.unreadable.map((ruleId) => ({ ruleId, state: null })),
        ],
      });
    });
    io.stdout(
      json
        ? `${JSON.stringify({ schemaVersion: 1, ...acknowledged }, null, 2)}\n`
        : `Acknowledged Lervo knowledge v${acknowledged.version} (rule set ${acknowledged.ruleSetDigest}).\n`,
    );
    return 0;
  } catch (error) {
    return fail(io, error, json);
  }
}

function fail(io: CliIo, error: unknown, json: boolean): number {
  writeCommandError(io, error, { json, usage: knowledgeStoreUsage });
  return 1;
}
