// ADR-0728: every hosted launch, a start, a reopen, and a room participant's launch alike, builds
// the session block again from the rule set and the agent's current instructions, and passes it to
// an adapter that declares `systemPromptFile`. Once the launch is prepared, the block's file is
// written as the settings file is, before the process starts, with the evidence the session's
// hooks read and the measure the attention report reads. A provider CLI too old to take the block
// launches without it, and the attention report names its version.
import { randomBytes } from "node:crypto";

import type {
  HostedLaunch,
  HostedLaunchIntent,
  HostedSessionAdapter,
  HostedSystemPrompt,
} from "@lervo/adapter-contract";
import { writePrivateTextFile } from "@lervo/repository-knowledge-runtime";

import { sessionBlock, type SessionBlock } from "./hosted-session-block.js";
import { withSessionEnvironment, type SessionNames } from "./hosted-session-environment.js";
import { hostedSessionPromptPath } from "./hosted-session-settings.js";
import { instructionLines } from "./room-context.js";
import { roomGuide, roomGuideText } from "./room-guide.js";
import { recordSessionBlockLaunch, sessionBlockMeasure } from "./session-block-size.js";
import { newLaunchId, writeSessionPromptEvidence } from "./session-prompt-evidence.js";
import { loadRepositoryRuleSet } from "./terminal-repository-rule-set.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { teamAgents } from "./workspace-participants.js";

/** What a launch adds for its session block. */
export interface SessionPromptPlan {
  /** The block for the launch intent, when the adapter takes one and there is one to carry. */
  readonly systemPrompt?: HostedSystemPrompt;
  /** The launch ID the session's environment names, with the block only. */
  readonly launchId?: string;
  /**
   * Writes the block's file, which the launch must have, then the evidence and the measure, which
   * a failure only leaves out: the hooks then deliver every rule as ADR-0719 says.
   */
  write(launch: HostedLaunch): Promise<void>;
}

/** The conversation an agent's session works in, whose guide the block carries (ADR-0919). */
export interface SessionPromptRoom {
  readonly projectId: string;
  /** The session joins to read and answer only. */
  readonly readOnly: boolean;
}

export interface SessionPromptRequest {
  readonly adapter: HostedSessionAdapter;
  readonly sessionId: string;
  readonly workingDirectory: string;
  readonly repositoryRoot: string;
  /** The agent whose session it is, whose owner instructions the block carries. */
  readonly agentId?: string;
  readonly room: SessionPromptRoom;
  readonly now?: Date;
}

/** The reads a plan makes; tests replace them. */
export interface SessionPromptPorts {
  roots(workingDirectory: string): Promise<{ evidenceRoot: string; executionRoot: string }>;
  ruleSet: typeof loadRepositoryRuleSet;
  instructions(repositoryRoot: string, agentId: string): Promise<SessionInstructions>;
  readonly guide: typeof roomGuide;
  promptPath(sessionId: string): string;
  launchId(): string;
}

type SessionInstructions = Parameters<typeof instructionLines>[0];

export const defaultSessionPromptPorts: SessionPromptPorts = {
  roots: (workingDirectory) => resolveTerminalRoots(workingDirectory),
  ruleSet: loadRepositoryRuleSet,
  instructions: async (repositoryRoot, agentId) =>
    (await teamAgents(repositoryRoot)).find((agent) => agent.agentId === agentId)?.instructions,
  guide: roomGuide,
  promptPath: (sessionId) => hostedSessionPromptPath(sessionId),
  launchId: () => newLaunchId(() => randomBytes(12).toString("hex")),
};

const NOTHING: SessionPromptPlan = { write: async () => undefined };

/**
 * The session block plan for one launch. It never throws: a plan that cannot be made launches
 * without the block, and the hooks deliver as ADR-0719 says.
 */
export async function planSessionPrompt(
  request: SessionPromptRequest,
  ports: SessionPromptPorts = defaultSessionPromptPorts,
): Promise<SessionPromptPlan> {
  const now = request.now ?? new Date();
  const roots = await ports.roots(request.workingDirectory).catch(() => ({
    evidenceRoot: request.workingDirectory,
    executionRoot: request.workingDirectory,
  }));
  const { adapter } = request;
  if (!adapter.capabilities.systemPromptFile) {
    const outcome = withoutBlockOutcome(adapter, now);
    if (outcome === null) return NOTHING;
    return {
      write: () => recordSessionBlockLaunch(roots.evidenceRoot, outcome).catch(() => undefined),
    };
  }
  const block = await buildBlock(request, roots, now, ports).catch(() => null);
  if (block === null) return NOTHING;
  const launchId = ports.launchId();
  return {
    systemPrompt: { text: block.text, path: ports.promptPath(request.sessionId) },
    launchId,
    write: async (launch) => {
      if (launch.systemPromptFile === null) return;
      await writePrivateTextFile(launch.systemPromptFile.path, launch.systemPromptFile.content);
      await writeSessionPromptEvidence({
        evidenceRoot: roots.evidenceRoot,
        provider: adapter.provider,
        providerSessionId: request.sessionId,
        launchId,
        rules: block.rules,
        instructionsDigest: block.instructionsDigest,
        guideDigest: block.guideDigest,
        now,
      }).catch(() => undefined);
      await recordSessionBlockLaunch(roots.evidenceRoot, {
        kind: "carried",
        measure: sessionBlockMeasure(block, now),
      }).catch(() => undefined);
    },
  };
}

/**
 * What a launch without the block records: a provider CLI too old to take it, which only the owner
 * upgrades, or a probe that could not tell, which says why and asks the owner nothing. An adapter
 * that cannot take the block at all, such as Codex, records nothing.
 */
function withoutBlockOutcome(
  adapter: HostedSessionAdapter,
  now: Date,
): Parameters<typeof recordSessionBlockLaunch>[1] | null {
  const at = now.toISOString();
  const unavailable = adapter.systemPromptFileUnavailable;
  if (unavailable !== undefined)
    return {
      kind: "unsupported",
      unsupported: { at, provider: adapter.provider, version: unavailable.version },
    };
  const unchecked = adapter.systemPromptFileUnchecked;
  if (unchecked !== undefined)
    return {
      kind: "unchecked",
      unchecked: {
        at,
        provider: adapter.provider,
        version: unchecked.version,
        reason: unchecked.reason,
      },
    };
  return null;
}

async function buildBlock(
  request: SessionPromptRequest,
  roots: { evidenceRoot: string; executionRoot: string },
  now: Date,
  ports: SessionPromptPorts,
): Promise<SessionBlock | null> {
  const loaded = await ports.ruleSet({ ...roots, hook: "HostedLaunch", now });
  const instructions =
    request.agentId === undefined
      ? undefined
      : await ports.instructions(request.repositoryRoot, request.agentId).catch(() => undefined);
  // A start prints the guide its launch does not carry, so a failed read here loses nothing.
  const guide =
    request.agentId === undefined
      ? null
      : await ports
          .guide({
            ...request.room,
            repositoryRoot: request.repositoryRoot,
            agentId: request.agentId,
            provider: request.adapter.provider,
          })
          .then(roomGuideText, () => null);
  return sessionBlock(loaded, instructionLines(instructions), instructions?.length ?? 0, guide);
}

/**
 * The launch of `intent` with the session's block and its environment, for a reopen or a
 * participant's launch, and the write that must run before the launch returns.
 */
export async function prepareLaunchWithSessionPrompt(
  context: {
    adapter: HostedSessionAdapter;
    repositoryRoot: string;
    agentId?: string | undefined;
    room: SessionPromptRoom;
  },
  intent: HostedLaunchIntent,
  names: SessionNames,
): Promise<{ launch: HostedLaunch; writeSessionPrompt: () => Promise<void> }> {
  const plan = await planSessionPrompt({
    adapter: context.adapter,
    sessionId: intent.sessionId,
    workingDirectory: intent.workingDirectory,
    repositoryRoot: context.repositoryRoot,
    room: context.room,
    ...(context.agentId === undefined ? {} : { agentId: context.agentId }),
  });
  const launch = withSessionEnvironment(
    context.adapter.prepareLaunch(
      plan.systemPrompt === undefined ? intent : { ...intent, systemPrompt: plan.systemPrompt },
    ),
    plan.launchId === undefined ? names : { ...names, launchId: plan.launchId },
  );
  return { launch, writeSessionPrompt: () => plan.write(launch) };
}
