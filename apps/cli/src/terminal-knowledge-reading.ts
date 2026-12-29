// Each provider's knowledge reading for the terminal hooks (ADR-0687, delivery), and the room a
// hook answer gives the rules: which reading a provider has, whether its deliveries can be
// observed, when its context resets, and how large its answers may be.
import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { codexKnowledge } from "@lervo/adapter-codex/knowledge";
import type {
  KnowledgeDeliveryReading,
  KnowledgeSessionStartSource,
} from "@lervo/adapter-contract";
import {
  KNOWLEDGE_ACTION_CHARACTERS,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

/**
 * Each provider's knowledge reading. The hook runtime imports only these light entries, never the
 * adapters. A provider without one has no pre-tool hook for knowledge, so its prompts carry its
 * rules; so does a session whose provider never ran its pre-tool hook, such as Codex in a path its
 * owner has not trusted.
 */
const readers: ReadonlyMap<string, KnowledgeDeliveryReading> = new Map([
  ["claude", claudeKnowledge],
  ["codex", codexKnowledge],
]);

/** Whether a provider's deliveries can be observed in its transcript, so one is queued. */
export function knowledgeObservable(provider: string): boolean {
  return knowledgeReading(provider)?.modelContexts !== undefined;
}

/**
 * Whether the model may no longer hold what earlier hooks gave it at this point: a start the
 * provider declares as a reset, or any start or prompt of a provider with no observable signal.
 */
export function contextResets(
  provider: string,
  source: KnowledgeSessionStartSource | "prompt",
): boolean {
  const resets = knowledgeReading(provider)?.contextResetSources ?? "each_prompt";
  return resets === "each_prompt" || (source !== "prompt" && resets.includes(source));
}

export function knowledgeReading(provider: string): KnowledgeDeliveryReading | null {
  return readers.get(provider) ?? null;
}

/** Whether `prompt` is the provider's own notice of ended work, and nobody's words (ADR-1112). */
export const isProviderNotice = (provider: string, prompt: string): boolean =>
  knowledgeReading(provider)?.providerNotice?.(prompt) ?? false;

/** Room an answer keeps for what the hook adds after the knowledge, such as work changes. */
const OTHER_LINES_CHARACTERS = 1000;

/**
 * ADR-0719: room a prompt or tool call answer gives the rules that apply to every action the
 * session has not received, beside the rules its scope selects and the rest of the answer. What
 * does not fit comes with the next answer, so a rule is delayed, never left out.
 */
export function repositoryWideAnswerCharacters(contextCharacterLimit: number): number {
  return Math.max(
    KNOWLEDGE_ACTION_CHARACTERS,
    Math.min(4000, contextCharacterLimit - KNOWLEDGE_ACTION_CHARACTERS - OTHER_LINES_CHARACTERS),
  );
}

/** ADR-1022: where a tool answer's knowledge ends at most, the documents of its files included. */
export const governingAnswerCharacters = (contextCharacterLimit: number): number =>
  contextCharacterLimit - OTHER_LINES_CHARACTERS;

/** The largest answer a provider takes into the model's context whole. */
export const answerLimit = (provider: TerminalIntegrationProvider) =>
  knowledgeReading(provider)?.contextCharacterLimit ?? KNOWLEDGE_ACTION_CHARACTERS;
