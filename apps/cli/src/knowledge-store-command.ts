import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import {
  acknowledgeKnowledge,
  listKnowledgeRules,
  listKnowledgeSkills,
  measureKnowledgeStoreUse,
  readDeliverableKnowledgeRules,
  restoreKnowledgeRule,
  readKnowledgeAliases,
  readKnowledgeRule,
  type KnowledgeRuleRestorer,
  readKnowledgeSkill,
} from "@lervo/repository-knowledge-runtime";

import { writeCommandError } from "./command-error-output.js";
import { knowledgeProviderSession, launchedKnowledgeAgent } from "./knowledge-session-identity.js";
import {
  formatKnowledgeRule,
  formatKnowledgeRules,
  formatKnowledgeSkills,
  formatKnowledgeUse,
} from "./knowledge-store-format.js";
import { terminalConfirmation, type TerminalConfirmation } from "./terminal-confirmation.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

export const knowledgeStoreUsage = [
  "  lervo knowledge rules [show <rule-id|former-path> | usage | restore <rule-id> [--evidence <evt_…|sha256:…>...]] [--root <path>] [--json]",
  "  lervo knowledge skills [show <name>] [--root <path>] [--json]",
  "  lervo knowledge ack --version <n> [--applied <rule-id>...] [--session <provider-session-id>] [--agent <agent-id>] [--root <path>] [--json]",
].join("\n");

const AGENT_ID = /^agt_[a-f0-9]{24}$/u;

class KnowledgeStoreUsageError extends Error {}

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
): Promise<KnowledgeRuleRestorer> {
  if (evidence.length > 0) return { by: "lervo", evidenceRefs: evidence };
  const answer = await confirm(
    `Restore owner rule ${ruleId} to active, recorded as your own decision? Type yes to confirm: `,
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
 * The agent a session's launch record names. The provider is the one whose variable names the
 * session; a session passed with `--session` alone is looked up under each provider.
 */
async function ackSessionAgent(
  sessionId: string,
  environment: NodeJS.ProcessEnv,
): Promise<string | null> {
  const named = knowledgeProviderSession(environment);
  const providers =
    named?.providerSessionId === sessionId ? [named.provider] : (["claude", "codex"] as const);
  for (const provider of providers) {
    const agentId = await launchedKnowledgeAgent(provider, sessionId, environment);
    if (agentId !== null) return agentId;
  }
  return null;
}

/**
 * The provider session this command runs in. Each provider names it in the commands its session
 * runs; `--session` names it otherwise. Only its sha256 is recorded.
 */
function providerSessionId(explicit: string | undefined, environment: NodeJS.ProcessEnv) {
  return explicit ?? knowledgeProviderSession(environment)?.providerSessionId;
}

async function withStorage<T>(
  io: CliIo,
  root: string | undefined,
  action: (input: {
    storage: Awaited<ReturnType<typeof openKnowledgeStoreStorage>>;
    executionRoot: string;
  }) => Promise<T>,
): Promise<T> {
  // ADR-0687: the store is the project's, under the Lervo home, so every checkout reads one version.
  const roots = await resolveCommandRoots(resolve(io.cwd, root ?? "."));
  const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
  try {
    return await action({ storage, executionRoot: roots.executionRoot });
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
        `Specify \`rules\`, \`rules show <rule-id>\`, \`rules usage\`, or \`rules restore <rule-id>\`.`,
      );
    // Old events and epochs name a rule by the path it had before it moved to the store.
    const { resolvedId, rule } = await withStorage(io, values.root, async (input) => {
      const resolvedId = ruleId.includes("/")
        ? ((await readKnowledgeAliases(input.storage)).get(ruleId) ?? ruleId)
        : ruleId;
      return {
        resolvedId,
        rule: await readKnowledgeRule(input.storage, input.executionRoot, resolvedId),
      };
    });
    if (rule === null) {
      io.stderr(`No owner rule ${ruleId} exists.\n`);
      return 1;
    }
    io.stdout(
      json
        ? `${JSON.stringify({ schemaVersion: 1, ruleId: resolvedId, ...rule }, null, 2)}\n`
        : formatKnowledgeRule(rule),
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
    if (text === null) {
      io.stderr(`The store has no learned skill named ${name}.\n`);
      return 1;
    }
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
        session: { type: "string" },
        agent: { type: "string" },
      },
    });
    if (positionals.length !== 0 || typeof values.version !== "string")
      throw new KnowledgeStoreUsageError("`ack` takes --version and no positional argument.");
    const version = Number(values.version);
    if (!/^\d+$/u.test(values.version) || !Number.isSafeInteger(version))
      throw new KnowledgeStoreUsageError("--version is a store version number, such as 3.");
    const sessionId = providerSessionId(values.session, environment);
    // The agent the session's hosted launch names, as the gate finds it, or the one named here.
    const agentId =
      values.agent ??
      (sessionId === undefined ? null : await ackSessionAgent(sessionId, environment)) ??
      environment.LERVO_AGENT_ID;
    if (agentId === undefined || agentId === null || !AGENT_ID.test(agentId))
      throw new KnowledgeStoreUsageError(
        "Only an agent session acknowledges a version; pass --agent or run it from the agent's session.",
      );
    if (sessionId === undefined || sessionId.trim() === "")
      throw new KnowledgeStoreUsageError(
        "This provider does not name its session; pass --session with the provider session id.",
      );
    const acknowledged = await withStorage(io, values.root, async (input) =>
      acknowledgeKnowledge(input.storage, {
        sessionDigest: sha256(sessionId),
        agentId,
        version,
        appliedRuleIds: values.applied ?? [],
        // While the repository holds its rules, the session acknowledges its checkout's rule files.
        checkoutRuleSetDigest: (
          await readDeliverableKnowledgeRules(input.storage, input.executionRoot)
        ).ruleSetDigest,
      }),
    );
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
  if (error instanceof KnowledgeStoreUsageError || error instanceof TypeError) {
    io.stderr(`${error.message}\n${knowledgeStoreUsage}\n`);
    return 1;
  }
  writeCommandError(io, error, { json });
  return 1;
}
