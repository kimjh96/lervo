// The process that refreshes the residents' projections (pli_6f743315). Only a resident starts it.
import { CommandUsageError } from "./command-error-output.js";
import { KNOWLEDGE_BACKGROUND_TEXT } from "./knowledge-background-text.js";
import type { ResidentChannel } from "./resident-process.js";
import { sentFailure, type ProcessFailure } from "./resident-process-failure.js";

/** `lervo knowledge worker <this>`: serves the resident that started it, over its channel. */
export const PROJECTION_WORKER_FLAG = "--projections";

export type ProjectionRequest =
  { id: number; root: string; movedAt: string } | { id: number; abandoned: true };
export type ProjectionAnswer =
  | { id: number; ok: true }
  | { id: number; skipped: true }
  | { id: number; ok: false; failure: ProcessFailure };

/**
 * Answers each request in the order they came, once its refresh ended, until the resident is gone. One refresh runs at a
 * time: together they would all end when the last one does, and each one's Git would run out of its
 * time limit while the others hold this process.
 */
export async function serveResidentProjections(
  refresh: (root: string, movedAt: Date) => Promise<void>,
  channel: ResidentChannel = process,
): Promise<void> {
  if (channel.send === undefined)
    throw new CommandUsageError(KNOWLEDGE_BACKGROUND_TEXT.projectionsWithoutResident);
  const abandoned = new Set<number>();
  const asked = new Set<number>();
  let last: Promise<void> = Promise.resolve();
  const answer = async (id: number, root: string, movedAt: Date) => {
    const result: ProjectionAnswer = abandoned.has(id)
      ? { id, skipped: true }
      : await refresh(root, movedAt).then(
          (): ProjectionAnswer => ({ id, ok: true }),
          (error: unknown): ProjectionAnswer => ({ id, ok: false, failure: sentFailure(error) }),
        );
    // A resident that is gone reads no answer; its end is this process's end.
    channel.send!(result, undefined, undefined, () => undefined);
    asked.delete(id);
    abandoned.delete(id);
  };
  await new Promise<void>((resolve) => {
    channel.on("message", (message: unknown) => {
      const request = message as ProjectionRequest;
      if ("abandoned" in request) {
        if (asked.has(request.id)) abandoned.add(request.id);
        return;
      }
      asked.add(request.id);
      last = last.then(() => answer(request.id, request.root, new Date(request.movedAt)));
    });
    channel.on("disconnect", resolve);
  });
}
