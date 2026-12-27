// A hand-over in text alone, stopped at the turn's end (pli_e3e1ed02, names spec "A name without
// work stops the turn once"). A `@Name` calls nobody (ADR-0700), so a turn whose messages name an
// agent that none of the turn's work changes reached would leave its words with nobody. The first
// `Stop` sends the turn back once with the names; the second lets it end, as reconciliation's does.
// The names are judged as the turn's end judges them: in every message of the turn (pli_b1b8f789),
// with the same mentions, and the same `reached` and turn start.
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
import { turnTextsAtStop, type TurnTextsInput } from "./turn-texts-at-stop.js";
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
  /** The turn's text messages, oldest first; null when they cannot be read ({@link turnTextsAtStop}). */
  turnTexts(input: TurnTextsInput): Promise<readonly string[] | null>;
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
  turnTexts: turnTextsAtStop,
};

export interface TextHandoffInput {
  /** The repository whose work records the session's agent writes. */
  readonly root: string;
  readonly provider: TerminalIntegrationProvider;
  readonly providerSessionId: string;
  /** The turn's last message, as the provider gave it to `Stop`; absent when it gave none. */
  readonly text: string | null | undefined;
  /** The transcript the provider gave `Stop`, where the turn's earlier messages are read. */
  readonly transcriptPath?: string | undefined;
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
    `Lervo kept this turn open once: this turn's messages name ${list}, but none of this turn's work changes reached ${names.length === 1 ? "that agent" : "those agents"}, and a name calls nobody.`,
    "Hand the work over on a record before you end: `lervo work assign --to <agent-id> --title <text> --done-when <text> --from <message-id>|none --message <text>` for new work, `lervo work ask --question <text>` for a question, `lervo work return <item-id> --answer <text>` for an answer, or `lervo work return <item-id> --reason <text>` for a result you send back.",
    "If you meant no hand-over, record nothing and end. A later message that names the agent without `@` does not take it back: the name stays marked as one that called nobody, and your next turn is told so.",
  ].join("\n");
}

/** A check that could not finish: said, never passed as checked (rule_71ba2fb3). */
export function uncheckedTextHandoffMessage(code: string): string {
  return `Lervo could not check the names in this turn's messages against its work (${code}), so a name there may call nobody. If it hands work over, do that on a record with \`lervo work assign\`, \`ask\`, or \`return\`; otherwise end.`;
}

/**
 * The agents the turn's messages name, in the order they were first named: its earlier messages,
 * then the last one the provider gave `Stop`, which the transcript may not hold yet. Each message is
 * read alone, so code one leaves open never hides a name in the next.
 */
function namedInTurn(
  texts: readonly string[],
  last: string | null | undefined,
  team: Team,
): string[] {
  const all = typeof last === "string" ? [...texts, last] : texts;
  return [
    ...new Set(all.flatMap((text) => (text.includes("@") ? mentionedAgents(text, team) : []))),
  ];
}

async function check(
  input: TextHandoffInput,
  texts: readonly string[],
  ports: TextHandoffPorts,
): Promise<string | null> {
  const found = await ports.sessionAgent(input.provider, input.providerSessionId);
  if (found.status === "unreadable") return uncheckedTextHandoffMessage("session_agent_unreadable");
  // Only an agent of a conversation hands work over; any other session names nobody.
  if (found.status === "none" || found.agent.conversationId === null) return null;
  const { agentId, conversationId } = found.agent;
  const team = await ports.team(input.root);
  const named = namedInTurn(texts, input.text, team);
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
 * The turn's earlier messages, or none. They only add to the last message, so a read that fails or
 * outlasts half the check's time is the last message alone (names spec), never a block: the turn
 * end still judges them all, and the rest of the time stays with the work ledger.
 */
async function earlierTexts(
  input: TextHandoffInput,
  ports: TextHandoffPorts,
): Promise<readonly string[]> {
  const now = performance.now();
  const until = now + (input.deadline - now) / 2;
  const read = await withinTerminalDeadline(until, "turn_texts", () =>
    ports.turnTexts(input),
  ).catch(() => null);
  return read ?? [];
}

/**
 * The block reason of a turn's first `Stop` when a message of the turn names an agent no work change
 * of the turn reached, or null. A turn none of whose messages has `@` reads nothing more. Where the
 * turn's earlier messages cannot be read, the last one alone is checked, and the turn end still
 * judges them all. Only the check of a name against the work says it could not check. It never
 * throws.
 */
export async function textHandoffAtStop(
  input: TextHandoffInput,
  ports: TextHandoffPorts = defaultTextHandoffPorts,
): Promise<string | null> {
  const texts = await earlierTexts(input, ports);
  const named = typeof input.text === "string" && input.text.includes("@");
  if (!named && !texts.some((text) => text.includes("@"))) return null;
  try {
    return await withinTerminalDeadline(input.deadline, "text_handoff_check", () =>
      check(input, texts, ports),
    );
  } catch (error) {
    const code =
      (error as { code?: unknown }).code === "hook_deadline_exceeded"
        ? "text_handoff_deadline"
        : "text_handoff_unreadable";
    return uncheckedTextHandoffMessage(code);
  }
}
