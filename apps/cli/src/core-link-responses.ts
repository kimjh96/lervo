// The core link's answers to commands (ADE core link, "Requests and responses"): the launch a
// command that starts work answers with, and the failure any request may end in. The server
// decides when each is written; these say what it holds.
import { errorCode } from "./command-error-output.js";
import type { Started } from "./core-link-commands.js";

/** `core.result` for a command that started or opened a session: its result, and its launch. */
export function startedResponse(started: Started, id: number): object {
  const { launch, ...result } = started;
  return {
    kind: "core.result",
    id,
    result,
    launch: {
      sessionId: started.sessionId,
      workspaceId: started.workspaceId,
      conversationMode: launch.mode,
      provider: started.provider,
      program: launch.program,
      arguments: launch.arguments,
      environment: launch.environment,
      workingDirectory: launch.workingDirectory,
      initialInput: launch.initialInput,
      environmentRemove: launch.environmentRemove,
      ...("transcript" in started ? { transcript: started.transcript } : {}),
      // A session that rotates names the one it replaces, whose index the host carries (ADR-0821).
      ...("continues" in started && started.continues !== undefined
        ? { continues: started.continues }
        : {}),
    },
  };
}

/** `core.failed` with the error's stable code, and the stage a `workspace.start` failed in. */
export function failedResponse(id: number, error: unknown): object {
  const details =
    error !== null && typeof error === "object" && "details" in error
      ? (error.details as Record<string, unknown>)
      : {};
  const stage = details.stage;
  return {
    kind: "core.failed",
    id,
    code: errorCode(error),
    ...(typeof stage === "string" ? { stage } : {}),
  };
}
