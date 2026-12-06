// A turn that ends without naming its next steps is held once (pli_a0cabb24, ADR-0731). A step an
// agent states only in words leaves nothing to bring it back, so every turn of a conversation's
// agent names the records that will, or `none`: with `--next` on a move, or with `lervo work next`.
// No word of the message is read. The first `Stop` sends the turn back once; the second lets it
// end, as the hand-over check does, and the missing name stays countable in the ledger.
import { workRecordEventSchemaVersion } from "@lervo/event-contract";
import { openProjectStorage } from "@lervo/project-storage";
import {
  sha256,
  namedNextSince,
  type TerminalIntegrationProvider,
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
      return (storage.writableEventSchemaVersion ?? 1) < workRecordEventSchemaVersion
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
  "For each next step your last message states, name its record with `lervo work next <item-id>...`: work you hold, or work you gave out whose result comes back to you. A step of your own that has no record yet gets one first: `lervo work assign --to <your agent ID> --title <text> --done-when <text> [--after <item-id>]`.",
  "If your message states no next step, run `lervo work next none`. Then end with the same message.",
].join("\n");

/** A check that could not finish: said, never passed as checked (rule_71ba2fb3). */
export function uncheckedNextStepsMessage(code: string): string {
  return `Lervo could not check whether this turn named its next steps (${code}). If your last message states one, name its record with \`lervo work next <item-id>...\`; otherwise end again.`;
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
  return namedNextSince(ledger, digest, input.since, agent) ? null : NEXT_STEPS_MESSAGE;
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
