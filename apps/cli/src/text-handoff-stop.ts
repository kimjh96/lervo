// A hand-over in text alone, stopped at the turn's end (pli_e3e1ed02, names spec "A name without
// work stops the turn once"). A `@Name` calls nobody (ADR-0700), so a turn whose last message names
// an agent that none of the turn's work changes reached would leave its words with nobody. The
// first `Stop` sends the turn back once with the names; the second lets it end, as reconciliation's
// does. The names are judged as the turn's end judges them: the same mentions, and the same
// `reached` and turn start.
import { openProjectStorage } from "@lervo/project-storage";
import {
  type TerminalIntegrationProvider,
  unbackedNames,
  type WorkLedger,
} from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";

import { mentionedAgents } from "./room-mentions.js";
import { lookUpSessionAgent, type SessionAgentLookup } from "./session-agent.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { teamAgents, type TeamAgent } from "./workspace-participants.js";

/** The check reads small files and the work ledger; past this it says it could not check. */
export const TEXT_HANDOFF_CHECK_MS = 3_000;

type Team = readonly Pick<TeamAgent, "agentId" | "displayName">[];

export interface TextHandoffPorts {
  sessionAgent(
    provider: TerminalIntegrationProvider,
    providerSessionId: string,
  ): Promise<SessionAgentLookup>;
  team(root: string): Promise<Team>;
  ledger(root: string): Promise<WorkLedger>;
}

export const defaultTextHandoffPorts: TextHandoffPorts = {
  sessionAgent: (provider, providerSessionId) => lookUpSessionAgent(provider, providerSessionId),
  team: teamAgents,
  ledger: async (root) => {
    const storage = await openProjectStorage(root);
    try {
      return readWorkLedger(storage);
    } finally {
      await storage.close();
    }
  },
};

export interface TextHandoffInput {
  /** The repository whose work records the session's agent writes. */
  readonly root: string;
  readonly provider: TerminalIntegrationProvider;
  readonly providerSessionId: string;
  /** The turn's last message, as the provider gave it to `Stop`; absent when it gave none. */
  readonly text: string | null | undefined;
  /** When the turn's prompt was prepared; null when no prompt of the turn was recorded. */
  readonly since: string | null;
  /** On the `performance.now()` clock. */
  readonly deadline: number;
}

/** The block for names no work backs. */
export function textHandoffMessage(names: Team): string {
  const said = names.map(({ agentId, displayName }) => `\`@${displayName}\` (${agentId})`);
  const list =
    said.length < 3 ? said.join(" and ") : `${said.slice(0, -1).join(", ")}, and ${said.at(-1)}`;
  return [
    `Lervo kept this turn open once: your last message names ${list}, but none of this turn's work changes reached ${names.length === 1 ? "that agent" : "those agents"}, and a name calls nobody.`,
    "Hand the work over on a record before you end: `lervo work assign --to <agent-id> --title <text> --done-when <text>` for new work, `lervo work ask` for a question, or `lervo work return <item-id>` for an answer or a result. Then end with the same message.",
    "If you meant no hand-over, end again. The message is already shown, so writing the name again without `@` does not take it back: the name stays marked as one that called nobody, and your next turn is told so.",
  ].join("\n");
}

/** A check that could not finish: said, never passed as checked (rule_71ba2fb3). */
export function uncheckedTextHandoffMessage(code: string): string {
  return `Lervo could not check the names in your last message against this turn's work (${code}), so a name there may call nobody. If it hands work over, do that on a record with \`lervo work assign\`, \`ask\`, or \`return\`; otherwise end again.`;
}

async function check(input: TextHandoffInput, ports: TextHandoffPorts): Promise<string | null> {
  const found = await ports.sessionAgent(input.provider, input.providerSessionId);
  if (found.status === "unreadable") return uncheckedTextHandoffMessage("session_agent_unreadable");
  // Only an agent of a conversation hands work over; any other session names nobody.
  if (found.status === "none" || found.agent.conversationId === null) return null;
  const { agentId, conversationId } = found.agent;
  const team = await ports.team(input.root);
  const named = mentionedAgents(input.text!, team);
  if (named.every((each) => each === agentId)) return null;
  const unbacked = unbackedNames(await ports.ledger(input.root), {
    agent: { kind: "agent", agentId, workspaceId: conversationId },
    named,
    itemId: null,
    providerSessionDigest: null,
    since: input.since,
  });
  if (unbacked.length === 0) return null;
  return textHandoffMessage(unbacked.map((each) => team.find(({ agentId: id }) => id === each)!));
}

/**
 * The block reason of a turn's first `Stop` when its last message names an agent no work change of
 * the turn reached, or null. A message without `@` reads nothing. It never throws.
 */
export async function textHandoffAtStop(
  input: TextHandoffInput,
  ports: TextHandoffPorts = defaultTextHandoffPorts,
): Promise<string | null> {
  if (typeof input.text !== "string" || !input.text.includes("@")) return null;
  try {
    return await withinTerminalDeadline(input.deadline, "text_handoff_check", () =>
      check(input, ports),
    );
  } catch (error) {
    const code =
      (error as { code?: unknown }).code === "hook_deadline_exceeded"
        ? "text_handoff_deadline"
        : "text_handoff_unreadable";
    return uncheckedTextHandoffMessage(code);
  }
}
