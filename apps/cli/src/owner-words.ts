// The owner's words from the app, for the owner's rules (ADR-0467, ADR-0700). The app numbers what the
// owner wrote or chose there and nothing else, so no text is read to tell whose it is. A text without
// a number is kept for no rule. The words rest in the capture queue, with the number and, for an
// answer, the question the owner saw.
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
import { lookUpSessionAgent } from "./session-agent.js";

export interface OwnerWords {
  readonly sessionId: string;
  readonly messageId: string;
  readonly text: string;
  /** The question the owner saw, when this is the answer to one. */
  readonly question: string | null;
}

export async function keepOwnerWords(words: OwnerWords, now = new Date()): Promise<void> {
  const { sessionId, messageId, text, question } = words;
  const launch = await latestHostedLaunchOfSession(hostedLaunchRecordsPath(), sessionId);
  if (launch === null || (launch.provider !== "claude" && launch.provider !== "codex")) return;
  const { provider, projectId } = launch;
  const { repositoryRoot } = await resolveRegisteredRepository({
    registryPath: defaultRepositoryRegistryPath(),
    projectId,
  });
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
  if (queued.status === "queued") await requestKnowledgeResidentCycle(repositoryRoot);
}
