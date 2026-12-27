// ADR-0960: who holds this host's one knowledge cycle slot, for the convergence status and for
// operating attention.
import type {
  KnowledgeCycleSlotAttentionItemV1,
  KnowledgeCycleSlotUnreadableAttentionItemV1,
} from "@lervo/application-contract";
import { messageText } from "@lervo/message-catalog";
import { readFullCycleSlot } from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";
import { KNOWLEDGE_RESIDENT_ACTOR } from "./knowledge-resident-actor.js";

/** The slot as a person reads it: the holder by name, and times as ISO instants. */
export type KnowledgeCycleSlot =
  | { status: "free" }
  | { status: "unreadable"; code: string }
  | {
      status: "held";
      /** Null when this host's registry does not name the holder, or could not be read. */
      repository: string | null;
      /** Why the registry could not be read, so the holder's name is unknown; null when it was. */
      registryUnreadable: string | null;
      heldSince: string;
      step: string | null;
      stepSince: string | null;
      waiting: number;
      waitingSince: string | null;
      /** ADR-0982: something waits though the holder's cycle has reached its bound. */
      pastBound: boolean;
    };

const iso = (milliseconds: number) => new Date(milliseconds).toISOString();

/** A registry failure that carries no code of its own. */
const REGISTRY_UNREADABLE = "repository_registry_unreadable";

async function registeredRepositories(path: string | undefined) {
  try {
    const repositories = await listRegisteredRepositories(path ?? defaultRepositoryRegistryPath());
    return { repositories, unreadable: null };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return { repositories: [], unreadable: typeof code === "string" ? code : REGISTRY_UNREADABLE };
  }
}

/** Reads the slot. A registry that does not read is said with its code; the rest still shows. */
export async function readKnowledgeCycleSlot(
  now: Date,
  sources: { directory?: string; registryPath?: string } = {},
): Promise<KnowledgeCycleSlot> {
  const { repositories, unreadable } = await registeredRepositories(sources.registryPath);
  const reading = await readFullCycleSlot({
    repositoryRoots: repositories.map((repository) => repository.repositoryRoot),
    now: now.getTime(),
    ...(sources.directory === undefined ? {} : { directory: sources.directory }),
  });
  if (reading.status !== "held") return reading;
  const { holder } = reading;
  return {
    status: "held",
    repository:
      repositories.find((repository) => repository.repositoryRoot === holder.repositoryRoot)
        ?.name ?? null,
    registryUnreadable: unreadable,
    heldSince: iso(holder.heldSince),
    step: holder.step?.name ?? null,
    stepSince: holder.step === null ? null : iso(holder.step.since),
    waiting: reading.waiting,
    waitingSince: reading.waitingSince === null ? null : iso(reading.waitingSince),
    pastBound: reading.pastBound,
  };
}

type SlotItem = KnowledgeCycleSlotAttentionItemV1 | KnowledgeCycleSlotUnreadableAttentionItemV1;

/**
 * The item while something waits for the slot. A cycle nobody waits for is ordinary work, shown by
 * `lervo knowledge convergence status` only: one runs most of the time, and an item for each would
 * leave no report of this host ever current.
 */
export function knowledgeCycleSlotAttentionItems(
  slot: KnowledgeCycleSlot | null | undefined,
): SlotItem[] {
  if (slot === null || slot === undefined || slot.status === "free") return [];
  const base = {
    schemaVersion: 1,
    actionOwner: "host resident",
    requiresUserAction: false,
    blocking: false,
  } as const;
  if (slot.status === "unreadable")
    return [
      {
        ...base,
        kind: "knowledge_cycle_slot_unreadable",
        itemId: "knowledge_cycle_slot_unreadable",
        state: "observed",
        code: slot.code,
        instruction:
          "Lervo could not read who holds this host's knowledge cycle slot, so the holder is unknown. The next report reads it again.",
      },
    ];
  if (slot.waitingSince === null) return [];
  return [
    {
      ...base,
      kind: "knowledge_cycle_slot",
      itemId: "knowledge_cycle_slot",
      state: "informational",
      repository: slot.repository,
      registryUnreadable: slot.registryUnreadable,
      heldSince: slot.heldSince,
      step: slot.step,
      stepSince: slot.stepSince,
      waiting: slot.waiting,
      waitingSince: slot.waitingSince,
      pastBound: slot.pastBound,
      instruction:
        "Knowledge upkeep on this host runs for one repository at a time, and others wait for their turn. Nothing is needed; each goes on when the slot is free.",
    },
  ];
}

/** One line: the holder, its step and since when; what is not known says so. */
export function knowledgeCycleSlotSummary(item: KnowledgeCycleSlotAttentionItemV1): string {
  return messageText("knowledgeCycleSlot.summary", {
    ...(item.repository !== null
      ? { holder: "named", repository: item.repository }
      : item.registryUnreadable !== null
        ? { holder: "unreadable", unreadable: item.registryUnreadable }
        : { holder: "unnamed" }),
    heldSince: item.heldSince,
    bound: item.pastBound ? "past" : "within",
    ...(item.step === null
      ? { step: "unknown" }
      : item.stepSince === null
        ? { step: "sinceUnknown", stepName: item.step }
        : { step: "known", stepName: item.step, stepSince: item.stepSince }),
    waiting: item.waiting,
    waitingSince: item.waitingSince,
  });
}

/** The slot passes between residents on its own, so nothing waits on a person. */
export function knowledgeCycleSlotStep(item: SlotItem) {
  return {
    actor: KNOWLEDGE_RESIDENT_ACTOR,
    waitingSince: item.kind === "knowledge_cycle_slot" ? item.waitingSince : null,
    recommendation: "None: the slot passes to the next repository when its holder is done",
    inspectCommand: "lervo knowledge convergence status --json",
  };
}
