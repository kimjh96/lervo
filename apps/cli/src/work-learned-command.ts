// `--learned` on `lervo work` (ADR-0726 decision 1, pli_dcb45a59): the lesson is checked before
// the work changes, so a lesson that cannot be kept refuses the whole command and leaves the record
// as it was, with what to add; then the change is made and the lesson written. Its line is the
// command's last word, and the version it shows is the session's next base.
import { openKnowledgeStoreStorage, type ProjectStorage } from "@lervo/project-storage";
import { sha256, type WorkRecord } from "@lervo/repository-knowledge";
import { readPlanLedger } from "@lervo/repository-knowledge-runtime";

import { CommandFailure } from "./command-error-output.js";
import { markMemoryShown, readSeenMemory } from "./agent-memory-seen.js";
import type { WorkValues } from "./work-command-arguments.js";
import type { WorkCaller } from "./work-caller.js";
import {
  notKeptAfterChangeText,
  prepareLearned,
  refusedFirstText,
  writeLearned,
  type LearnedRequest,
} from "./work-learned.js";

export interface LearnedContext {
  readonly storage: ProjectStorage;
  readonly caller: WorkCaller;
  readonly now: Date;
}

type Roots = { readonly evidenceRoot: string; readonly executionRoot: string };
type Request = Omit<LearnedRequest, "storage">;

async function requestOf(
  context: LearnedContext,
  roots: Roots,
  record: Pick<WorkRecord, "itemId" | "title" | "doneWhen" | "result">,
  values: WorkValues,
): Promise<Request> {
  return {
    text: values.learned ?? "",
    ...(values["learned-kind"] === undefined ? {} : { kind: values["learned-kind"] }),
    ...(values["learned-subject"] === undefined ? {} : { subject: values["learned-subject"] }),
    ...(values["learned-new-subject"] === undefined
      ? {}
      : { newSubject: values["learned-new-subject"] }),
    paths: values["learned-path"] ?? [],
    commit: values.commit ?? record.result?.commit ?? null,
    record: { itemId: record.itemId, title: record.title, doneWhen: record.doneWhen },
    agent: {
      agentId: context.caller.agent.agentId,
      workspaceId: context.caller.agent.workspaceId,
    },
    // A memory entry names its session as the store's deliveries do, by the provider session ID
    // alone; the caller's digest is the work ledger's, scoped by provider.
    sessionDigest: sha256(context.caller.session.providerSessionId),
    seen: await readSeenMemory(roots.evidenceRoot, context.caller.session),
    repositoryRoot: roots.executionRoot,
    readPlanLedger: () => readPlanLedger(context.storage),
    now: context.now,
  };
}

/**
 * Checks the lesson before the change: a lesson that cannot be kept refuses the command, which
 * changes nothing and says what to add, so running it again keeps both the change and the lesson.
 */
export async function checkLearnedFirst(
  context: LearnedContext,
  roots: Roots,
  record: Pick<WorkRecord, "itemId" | "title" | "doneWhen" | "result">,
  values: WorkValues,
): Promise<void> {
  const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
  try {
    const plan = await prepareLearned({
      ...(await requestOf(context, roots, record, values)),
      storage,
    });
    if (!("refusal" in plan)) return;
    // The text the refusal shows is seen now, so the same command run again starts from it.
    if (plan.shown !== undefined)
      await markMemoryShown(
        roots.evidenceRoot,
        context.caller.session,
        plan.shown.itemId,
        plan.shown.contentHash,
        context.now,
      ).catch(() => undefined);
    throw new CommandFailure(plan.code ?? "work_learned_not_kept", refusedFirstText(plan));
  } finally {
    await storage.close();
  }
}

/**
 * Writes the lesson after the change. It is checked again on the store as it is now; one that
 * another write made unkeepable meanwhile is said, with its text, never dropped in silence.
 */
export async function learnedLine(
  context: LearnedContext,
  roots: Roots,
  record: WorkRecord,
  values: WorkValues,
): Promise<string> {
  const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
  try {
    const request = { ...(await requestOf(context, roots, record, values)), storage };
    const plan = await prepareLearned(request);
    if ("none" in plan) return "";
    if ("refusal" in plan) return notKeptAfterChangeText(plan.refusal, request.text);
    const kept = await writeLearned(request, plan);
    // Unmarked, the session's next write on the lesson keeps both texts: nothing is lost.
    if (kept.shown !== null)
      await markMemoryShown(
        roots.evidenceRoot,
        context.caller.session,
        kept.shown.itemId,
        kept.shown.contentHash,
        context.now,
      ).catch(() => undefined);
    return kept.line;
  } finally {
    await storage.close();
  }
}
