// A turn that ends without naming its next steps is held once (pli_a0cabb24, ADR-0731). A step an
// agent states only in words leaves nothing to bring it back, so every turn of a conversation's
// agent names the records that will, or `none`: with `--next` on a move, or with `lervo work next`.
// No word of the message is read. The first `Stop` sends the turn back once; the second lets it
// end, as the hand-over check does, and the missing name stays countable in the ledger. A step
// named by a record another agent holds, when nothing the turn changed reached that agent, gave
// it nothing new, and is held the same way (pli_42fc216b).
import { workRecordEventSchemaVersion, writerEventSchemaVersion } from "@lervo/event-contract";
import { openProjectStorage } from "@lervo/project-storage";
import {
  sha256,
  namedNextSince,
  unreachedNextSteps,
  type TerminalIntegrationProvider,
  type UnreachedStep,
  type WorkLedger,
} from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";

import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { defaultTextHandoffPorts, type TextHandoffPorts } from "./text-handoff-stop.js";

export interface NextStepsPorts {
  readonly sessionAgent: TextHandoffPorts["sessionAgent"];
  /** The work ledger, or null while work records are not written, when no step can be named. */
  ledger(root: string): Promise<WorkLedger | null>;
}

export const defaultNextStepsPorts: NextStepsPorts = {
  sessionAgent: defaultTextHandoffPorts.sessionAgent,
  ledger: async (root) => {
    const storage = await openProjectStorage(root);
    try {
      return writerEventSchemaVersion(storage.writableEventSchemaVersion) <
        workRecordEventSchemaVersion
        ? null
        : readWorkLedger(storage);
    } finally {
      await storage.close();
    }
  },
};

/** The check reads the launch records and the work ledger; past this it says it could not check. */
export const NEXT_STEPS_CHECK_MS = 3_000;

export interface NextStepsInput {
  readonly root: string;
  readonly provider: TerminalIntegrationProvider;
  readonly providerSessionId: string;
  /** When the turn's prompt was prepared; null when no prompt of the turn was recorded. */
  readonly since: string | null;
  /** On the `performance.now()` clock. */
  readonly deadline: number;
}

export const NEXT_STEPS_MESSAGE = [
  "Lervo kept this turn open once: it named no next step. Words alone bring nobody back, so name the records that will.",
  "For each next step your last message states, name its record with `lervo work next <item-id>...`: work you hold, or work you gave out whose result comes back to you. A step of your own that has no record yet gets one first: `lervo work assign --to <your agent ID> --title <text> --done-when <text> --from <message-id>|none [--after <item-id>]`.",
  "If your message states no next step, run `lervo work next none`.",
].join("\n");

/**
 * The reason a turn is held when a step it named is a record another agent holds, which no change
 * of the turn reached: the agent got nothing new from the turn (pli_42fc216b).
 */
export function unreachedNextStepsMessage(steps: readonly UnreachedStep[]): string {
  const listed = steps.map(({ itemId, agentId }) => `${itemId} (with ${agentId})`).join(", ");
  return [
    `Lervo kept this turn open once: you named ${listed} as next steps, but nothing this turn changed reached the agent holding them, so that agent got nothing new from this turn.`,
    "If your last message asks that agent for something new, give it on a record: `lervo work assign --to <agent-id> --title <text> --done-when <text> --from <message-id>|none --message <text>` for new work, or `lervo work return <item-id> --answer <text>` for an answer; then name that record with `lervo work next`. If you only wait for that work as it stands, record nothing and end.",
  ].join("\n");
}

/** A check that could not finish: said, never passed as checked (rule_71ba2fb3). */
export function uncheckedNextStepsMessage(code: string): string {
  return `Lervo could not check whether this turn named its next steps (${code}). If your last message states one, name its record with \`lervo work next <item-id>...\`; otherwise end.`;
}

async function check(
  input: NextStepsInput & { readonly since: string },
  ports: NextStepsPorts,
): Promise<string | null> {
  const found = await ports.sessionAgent(input.provider, input.providerSessionId);
  if (found.status === "unreadable") return uncheckedNextStepsMessage("session_agent_unreadable");
  // Only a conversation's agent has work records; any other session is not asked.
  if (found.status === "none" || found.agent.conversationId === null) return null;
  // The digest `lervo work` names its session by (work-caller.ts).
  const digest = sha256(`${input.provider}\0${input.providerSessionId}`);
  const ledger = await ports.ledger(input.root);
  // Before work records are written there is nothing to name, so nothing is asked.
  if (ledger === null) return null;
  const agent = {
    kind: "agent" as const,
    agentId: found.agent.agentId,
    workspaceId: found.agent.conversationId,
  };
  if (!namedNextSince(ledger, digest, input.since, agent)) return NEXT_STEPS_MESSAGE;
  const unreached = unreachedNextSteps(ledger, digest, input.since, agent);
  return unreached.length === 0 ? null : unreachedNextStepsMessage(unreached);
}

/**
 * The block reason of a turn's first `Stop` when the turn named no next steps, or null. A turn
 * whose start was not recorded is not asked, since nothing says which names are its own. It never
 * throws.
 */
export async function nextStepsAtStop(
  input: NextStepsInput,
  ports: NextStepsPorts = defaultNextStepsPorts,
): Promise<string | null> {
  const since = input.since;
  if (since === null) return null;
  try {
    return await withinTerminalDeadline(input.deadline, "next_steps_check", () =>
      check({ ...input, since }, ports),
    );
  } catch (error) {
    const code =
      (error as { code?: unknown }).code === "hook_deadline_exceeded"
        ? "next_steps_deadline"
        : "next_steps_unreadable";
    return uncheckedNextStepsMessage(code);
  }
}
