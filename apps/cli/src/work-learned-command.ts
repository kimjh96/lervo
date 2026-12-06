// `--learned` on `lervo work` (ADR-0726 decision 1): opens the knowledge store, reads what this
// session saw of its memory, and keeps the lesson with the change that just happened. Its line is
// the command's last word, and the version it shows is the session's next base; a lesson that is
// not kept never undoes the change.
import { openKnowledgeStoreStorage, type ProjectStorage } from "@lervo/project-storage";
import type { WorkRecord } from "@lervo/repository-knowledge";
import { readPlanLedger } from "@lervo/repository-knowledge-runtime";

import { markMemoryShown, readSeenMemory } from "./agent-memory-seen.js";
import type { WorkValues } from "./work-command-arguments.js";
import type { WorkCaller } from "./work-caller.js";
import { keepLearned } from "./work-learned.js";

export async function learnedLine(
  context: {
    readonly storage: ProjectStorage;
    readonly caller: WorkCaller;
    readonly now: Date;
  },
  roots: { readonly evidenceRoot: string; readonly executionRoot: string },
  record: WorkRecord,
  values: WorkValues,
): Promise<string> {
  const text = values.learned ?? "";
  const session = context.caller.session;
  const seen = await readSeenMemory(roots.evidenceRoot, session);
  const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
  try {
    const kept = await keepLearned({
      text,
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
      sessionDigest: context.caller.sessionDigest,
      seen,
      repositoryRoot: roots.executionRoot,
      storage,
      readPlanLedger: () => readPlanLedger(context.storage),
      now: context.now,
    });
    // Unmarked, the session's next write on the lesson keeps both texts: nothing is lost.
    if (kept.shown !== null)
      await markMemoryShown(
        roots.evidenceRoot,
        session,
        kept.shown.itemId,
        kept.shown.contentHash,
      ).catch(() => undefined);
    return kept.line;
  } finally {
    await storage.close();
  }
}
