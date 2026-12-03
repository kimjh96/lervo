// The owner's words from the app, for the owner's rules (ADR-0467, ADR-0700). The app numbers what the
// owner wrote or chose there and nothing else, so no text is read to tell whose it is. A text without
// a number is kept for no rule. The words rest in the capture queue, with the number and, for an
// answer, the question the owner saw, once the app says their agent got them.
import {
  enqueueInstructionCapture,
  readPrecedingAgentTurn,
  requestKnowledgeResidentCycle,
} from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  resolveRegisteredRepository,
} from "@lervo/repository-registry";

import { hostedLaunchRecordsPath, latestHostedLaunchOfSession } from "./hosted-launch-records.js";
import {
  forgetOwnerWords,
  heldOwnerWordsOf,
  heldOwnerWordsPath,
  holdOwnerWords,
  settleHeldOwnerWords,
  type ReportOutcome,
} from "./owner-words-held.js";
import { lookUpSessionAgent } from "./session-agent.js";

export interface OwnerWords {
  readonly sessionId: string;
  readonly messageId: string;
  readonly text: string;
  /** The question the owner saw, when this is the answer to one. */
  readonly question: string | null;
  /** When the owner pressed Send, as the app says (`decoder.pressed_at`). */
  readonly pressedAtMs?: number | undefined;
}

/** The session's provider and its repository; null where the owner's words are kept for no rule. */
async function placeOf(sessionId: string) {
  const launch = await latestHostedLaunchOfSession(hostedLaunchRecordsPath(), sessionId);
  if (launch === null || (launch.provider !== "claude" && launch.provider !== "codex")) return null;
  const { repositoryRoot } = await resolveRegisteredRepository({
    registryPath: defaultRepositoryRegistryPath(),
    projectId: launch.projectId,
  });
  return { provider: launch.provider, repositoryRoot } as const;
}

/** Holds them until the app says how the message went; tried once more, and then it throws. */
export async function keepOwnerWords(
  words: OwnerWords,
  now = new Date(),
  path = heldOwnerWordsPath(),
): Promise<void> {
  let said: ReportOutcome | null = null;
  await twice(async () => {
    said = await hold(words, now, path);
  });
  // The app said already that their agent got them, while they were being held.
  if (said === "written") await twice(() => queue(words.messageId, path));
}

/**
 * The app said how the message went. Only words their agent got are queued for the owner's rules;
 * the others are not, and those of which nobody knows are counted for the owner's list. Queuing is
 * tried once more, and then it throws.
 */
export async function settleOwnerWords(
  { messageId, outcome }: { readonly messageId: string; readonly outcome: ReportOutcome },
  path = heldOwnerWordsPath(),
  now = new Date(),
): Promise<void> {
  if (await settleHeldOwnerWords(path, messageId, outcome, now))
    await twice(() => queue(messageId, path));
}

async function twice(work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch {
    await work();
  }
}

async function hold(words: OwnerWords, now: Date, path: string): Promise<ReportOutcome | null> {
  const { sessionId, messageId, text, question, pressedAtMs } = words;
  const place = await placeOf(sessionId);
  if (place === null) return null;
  const { provider, repositoryRoot } = place;
  const agent = await lookUpSessionAgent(provider, sessionId);
  const precedingAgentTurn =
    question ??
    (await readPrecedingAgentTurn({ repositoryRoot, provider, providerSessionId: sessionId, now }));
  return holdOwnerWords(
    path,
    {
      messageId,
      repositoryRoot,
      provider,
      ownerTurn: text,
      precedingAgentTurn,
      addressedAgentId: agent.status === "agent" ? agent.agent.agentId : null,
      keptAt: now.toISOString(),
      saidAt: saidAt(pressedAtMs, now).toISOString(),
    },
    now,
  );
}

/** When the owner said them: when they pressed Send, else when the core got them, never later. */
function saidAt(pressedAtMs: number | undefined, now: Date): Date {
  return pressedAtMs === undefined || !(pressedAtMs <= now.getTime()) ? now : new Date(pressedAtMs);
}

async function queue(messageId: string, path: string): Promise<void> {
  const words = await heldOwnerWordsOf(path, messageId);
  if (words === null) return;
  const { repositoryRoot, keptAt, saidAt: said, ...capture } = words;
  const queued = await enqueueInstructionCapture({
    ...capture,
    repositoryRoot,
    source: "terminal_prompt",
    // The owner said them when they were held; the queue keeps them as of the report, so a late
    // report neither expires them nor makes them later words than what the owner said since.
    saidAt: new Date(said ?? keptAt),
    now: new Date(),
  });
  // Words the queue turns away, as too large, taught no rule: the owner's list counts them.
  const lost = queued.status === "skipped" && queued.reason !== "empty_turn";
  await forgetOwnerWords(path, messageId, lost ? new Date() : undefined);
  if (queued.status === "queued")
    await requestKnowledgeResidentCycle(repositoryRoot).catch(() => undefined);
}
