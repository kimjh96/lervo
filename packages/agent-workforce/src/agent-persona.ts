// Each team agent's persona (pli_39b90759): how the owner wants it to speak and act, in the owner's
// own words. The agent record keeps the text; the identity event keeps only its digest.
import { createHash } from "node:crypto";

import { registry } from "./agent-registry.js";
import type { WorkforceAgent, WorkforceEventRecorder } from "./types.js";
import { AGENT_ID, fail, validAgentPersona } from "./workforce-state-validation.js";
import { transition } from "./workforce-state-io.js";

const digest = (text: string | undefined) =>
  text === undefined ? null : createHash("sha256").update(text).digest("hex");

/** Sets a team agent's persona, or clears it with `null`. */
export async function changeAgentPersona(input: {
  repositoryRoot: string;
  agentId: string;
  expectedRevision: number;
  persona: string | null;
  actorAgentId?: string;
  now?: Date;
  recordEvent?: WorkforceEventRecorder;
}): Promise<WorkforceAgent> {
  if (
    !AGENT_ID.test(input.agentId) ||
    (input.persona !== null && !validAgentPersona(input.persona))
  )
    fail("agent_invalid", "The agent persona transition is invalid.");
  const now = input.now ?? new Date();
  const current = await registry(input.repositoryRoot);
  const index = current.value.agents.findIndex((agent) => agent.agentId === input.agentId);
  if (index < 0) fail("agent_not_found", "The agent does not exist.");
  const existing = current.value.agents[index]!;
  if (
    existing.revision !== input.expectedRevision ||
    existing.status === "retired" ||
    existing.origin === "lervo"
  )
    fail("agent_state_conflict", "The agent revision, lifecycle, or origin conflicts.");
  const { persona: previous, ...rest } = existing;
  const agent: WorkforceAgent = {
    ...rest,
    ...(input.persona === null ? {} : { persona: input.persona }),
    revision: existing.revision + 1,
    updatedAt: now.toISOString(),
  };
  const agents = current.value.agents.map((candidate, candidateIndex) =>
    candidateIndex === index ? agent : candidate,
  );
  return transition({
    path: current.path,
    lockPath: current.lockPath,
    now,
    content: `${JSON.stringify({ ...current.value, agents }, null, 2)}\n`,
    result: structuredClone(agent),
    ...(input.recordEvent === undefined ? {} : { recordEvent: input.recordEvent }),
    expectedBefore: current.source,
    event: {
      type: "agent.identity.changed",
      occurredAt: agent.updatedAt,
      actorAgentId: input.actorAgentId ?? null,
      payload: {
        changeKind: "persona",
        agentId: agent.agentId,
        previousPersonaSha256: digest(previous),
        personaSha256: digest(input.persona ?? undefined),
        revision: agent.revision,
      },
    },
  });
}
