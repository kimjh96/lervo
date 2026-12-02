// The owner's words from the app, for the owner's rules (ADR-0467, ADR-0700). The app numbers what the
// owner wrote or chose there and nothing else, so no text is read to tell whose it is. A text without
// a number is kept for no rule. The words rest in the capture queue, with the number and, for an
// answer, the question the owner saw.
import {
  enqueueInstructionCapture,
  readPrecedingAgentTurn,
  removeCaptureOfMessage,
  requestKnowledgeResidentCycle,
} from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  resolveRegisteredRepository,
} from "@lervo/repository-registry";

import { hostedLaunchRecordsPath, latestHostedLaunchOfSession } from "./hosted-launch-records.js";
import { lookUpSessionAgent } from "./session-agent.js";

export interface OwnerWords {
  readonly sessionId: string;
  readonly messageId: string;
  readonly text: string;
  /** The question the owner saw, when this is the answer to one. */
  readonly question: string | null;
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

/** Keeps them; tried once more when that fails, and then it throws. */
export async function keepOwnerWords(words: OwnerWords, now = new Date()): Promise<void> {
  try {
    await keep(words, now);
  } catch {
    await keep(words, now);
  }
}

/** No agent got the message, and its words went back to the owner: they are no candidate. */
export async function dropOwnerWords(
  words: Pick<OwnerWords, "sessionId" | "messageId">,
): Promise<void> {
  const place = await placeOf(words.sessionId);
  if (place !== null) await removeCaptureOfMessage(place.repositoryRoot, words.messageId);
}

async function keep(words: OwnerWords, now: Date): Promise<void> {
  const { sessionId, messageId, text, question } = words;
  const place = await placeOf(sessionId);
  if (place === null) return;
  const { provider, repositoryRoot } = place;
  const agent = await lookUpSessionAgent(provider, sessionId);
  const queued = await enqueueInstructionCapture({
    repositoryRoot,
    source: "terminal_prompt",
    provider,
    ownerTurn: text,
    precedingAgentTurn:
      question ??
      (await readPrecedingAgentTurn({
        repositoryRoot,
        provider,
        providerSessionId: sessionId,
        now,
      })),
    addressedAgentId: agent.status === "agent" ? agent.agent.agentId : null,
    messageId,
    now,
  });
  if (queued.status === "queued")
    await requestKnowledgeResidentCycle(repositoryRoot).catch(() => undefined);
}
