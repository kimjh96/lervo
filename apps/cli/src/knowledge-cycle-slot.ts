// ADR-0960: who holds this host's one knowledge cycle slot, for the convergence status and for
// operating attention.
import type {
  KnowledgeCycleSlotAttentionItemV1,
  KnowledgeCycleSlotUnreadableAttentionItemV1,
} from "@lervo/application-contract";
import { readFullCycleSlot } from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

/** The slot as a person reads it: the holder by name, and times as ISO instants. */
export type KnowledgeCycleSlot =
  | { status: "free" }
  | { status: "unreadable"; code: string }
  | {
      status: "held";
      /** Null when this host's registry does not name the holder. */
      repository: string | null;
      heldSince: string;
      step: string | null;
      stepSince: string | null;
      waiting: number;
      waitingSince: string | null;
    };

const iso = (milliseconds: number) => new Date(milliseconds).toISOString();

/** Reads the slot. Without a readable registry the holder has no name, and the rest still shows. */
export async function readKnowledgeCycleSlot(
  now: Date,
  sources: { directory?: string; registryPath?: string } = {},
): Promise<KnowledgeCycleSlot> {
  const repositories = await Promise.resolve()
    .then(() => listRegisteredRepositories(sources.registryPath ?? defaultRepositoryRegistryPath()))
    .catch(() => []);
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
    heldSince: iso(holder.heldSince),
    step: holder.step?.name ?? null,
    stepSince: holder.step === null ? null : iso(holder.step.since),
    waiting: reading.waiting,
    waitingSince: reading.waitingSince === null ? null : iso(reading.waitingSince),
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
      heldSince: slot.heldSince,
      step: slot.step,
      stepSince: slot.stepSince,
      waiting: slot.waiting,
      waitingSince: slot.waitingSince,
      instruction:
        "Knowledge upkeep on this host runs for one repository at a time, and others wait for their turn. Nothing is needed; each goes on when the slot is free.",
    },
  ];
}

/** One line: the holder, its step and since when; what is not known says so. */
export function knowledgeCycleSlotSummary(item: KnowledgeCycleSlotAttentionItemV1): string {
  const step =
    item.step === null ? "step unknown" : `${item.step} since ${item.stepSince ?? "unknown"}`;
  return `${item.repository ?? "a repository this host does not name"} holds it since ${item.heldSince} · ${step} · ${item.waiting} waiting since ${item.waitingSince}`;
}

/** The slot passes between residents on its own, so nothing waits on a person. */
export function knowledgeCycleSlotStep(item: SlotItem) {
  return {
    actor: "knowledge resident",
    waitingSince: item.kind === "knowledge_cycle_slot" ? item.waitingSince : null,
    recommendation: "None: the slot passes to the next repository when its holder is done",
    inspectCommand: "lervo knowledge convergence status --json",
  };
}
