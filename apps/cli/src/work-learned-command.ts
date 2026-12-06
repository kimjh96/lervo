// `--learned` on `lervo work` (ADR-0726 decision 1): opens the knowledge store, reads what this
// session was delivered, and keeps the lesson with the change that just happened. Its line is the
// command's last word; a lesson that is not kept never undoes the change.
import { openKnowledgeStoreStorage, type ProjectStorage } from "@lervo/project-storage";
import type { WorkRecord } from "@lervo/repository-knowledge";
import { readPlanLedger } from "@lervo/repository-knowledge-runtime";

import type { WorkValues } from "./work-command-arguments.js";
import type { WorkCaller } from "./work-caller.js";
import { keepLearned } from "./work-learned.js";
import { readTerminalKnowledgeSession } from "./terminal-knowledge-session.js";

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
  const delivered = (
    await readTerminalKnowledgeSession(
      roots.evidenceRoot,
      context.caller.session.provider,
      context.caller.session.providerSessionId,
    )
  ).delivered;
  const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
  try {
    return await keepLearned({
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
      delivered,
      repositoryRoot: roots.executionRoot,
      storage,
      readPlanLedger: () => readPlanLedger(context.storage),
      now: context.now,
    });
  } finally {
    await storage.close();
  }
}
