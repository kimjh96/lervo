// The process that refreshes the residents' projections (pli_6f743315). Only a resident starts it.
import { CommandUsageError } from "./command-error-output.js";
import { KNOWLEDGE_BACKGROUND_TEXT } from "./knowledge-background-text.js";

/** `lervo knowledge worker <this>`: serves the resident that started it, over its channel. */
export const PROJECTION_WORKER_FLAG = "--projections";

export type ProjectionRequest =
  { id: number; root: string; movedAt: string } | { id: number; abandoned: true };
export type ProjectionAnswer =
  | { id: number; ok: true }
  | { id: number; skipped: true }
  | {
      id: number;
      ok: false;
      name: string;
      code: string | null;
      message: string;
      /** Where it was thrown, and SQLite's result code: the resident's log names both. */
      stack: string | null;
      errcode: number | null;
    };

/** The channel to the resident: Node's own, when a resident started this process. */
export type ProjectionChannel = Pick<NodeJS.Process, "on" | "send">;

function failure(id: number, error: unknown): ProjectionAnswer {
  const { name, message, code, stack, errcode } = (error ?? {}) as Partial<
    NodeJS.ErrnoException & { errcode: unknown }
  >;
  return {
    id,
    ok: false,
    name: typeof name === "string" ? name : "Error",
    code: typeof code === "string" ? code : null,
    message: typeof message === "string" ? message : "",
    stack: typeof stack === "string" ? stack : null,
    errcode: typeof errcode === "number" ? errcode : null,
  };
}

/**
 * Answers each request in the order they came, once its refresh ended, until the resident is gone. One refresh runs at a
 * time: together they would all end when the last one does, and each one's Git would run out of its
 * time limit while the others hold this process.
 */
export async function serveResidentProjections(
  refresh: (root: string, movedAt: Date) => Promise<void>,
  channel: ProjectionChannel = process,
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
          (error: unknown) => failure(id, error),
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
