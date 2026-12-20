// What a closing turn read and wrote through the provider's own file tools, in order, from its
// stretch of the provider's transcript (ADR-0852, section 5). Each call is judged with its recorded
// result: a call with no result or a refused one read and wrote nothing, and only a result the
// adapter declares shows the text of the files it reads counts as a read. An error result, a search
// that shows names, a count, or matching lines, and a shell command's output do not. A file tool's
// write counts only when the provider marked its result as no error; one marked an error wrote
// nothing. A file tool's write whose result carries no mark is an `unproven_write` step, a point
// where its paths may have been written. A possible write (ADR-0860), a program the hook held for
// the rules for an edit, is an `unbounded_write` step whatever its result, since a command that
// failed may still have written: the words it names do not bound what it wrote, as with
// `prettier --write .` or `pnpm format`, so it is a point where any path may have been written. A
// call that ran and is not only a file tool is an `unobserved` step, since it may have read
// anything. The whole stretch is read in
// bounded chunks of whole lines: the adapter's reader keeps a call until the chunk that records its
// result, so chunks give the steps the whole stretch does. A turn whose stretch cannot be read
// whole is `unknown` with why, never an empty or partial list.
import { resolve } from "node:path";

import type { TerminalTurnLoadedUnknownReason } from "@lervo/schemas";
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import {
  readTurnTranscriptChunks,
  type TranscriptPosition,
} from "@lervo/repository-knowledge-runtime";

import { knowledgeReading } from "./terminal-knowledge-reading.js";

/**
 * One call of the turn: the absolute paths whose text a file tool showed, that it is proven to have
 * written, or that it may have written without proof; a call that may have written any path; or a
 * call that is not only a file tool, such as a shell command, whose reads are not observed.
 */
export type TurnFileStep =
  | { readonly kind: "read" | "write" | "unproven_write"; readonly paths: readonly string[] }
  | { readonly kind: "unbounded_write" }
  | { readonly kind: "unobserved" };

export type TurnFileSteps =
  | { readonly status: "observed"; readonly steps: readonly TurnFileStep[] }
  | { readonly status: "unknown"; readonly reason: TerminalTurnLoadedUnknownReason };

/**
 * The turn's file steps from `start` to `end` of its transcript. `start` is null when neither the
 * turn nor where it starts is proven, and the steps are then unknown.
 */
export async function turnFileSteps(input: {
  provider: TerminalIntegrationProvider;
  start: TranscriptPosition | null;
  end: TranscriptPosition | null;
  workingDirectory: string;
}): Promise<TurnFileSteps> {
  const reading = knowledgeReading(input.provider);
  const next = reading?.turnToolResultReader?.();
  if (reading === null || next === undefined)
    return { status: "unknown", reason: "no_turn_reading" };
  if (input.start === null || input.end === null || input.start.path !== input.end.path)
    return { status: "unknown", reason: "turn_start_unknown" };
  const steps: TurnFileStep[] = [];
  const read = await readTurnTranscriptChunks(
    input.start.path,
    input.start.offset,
    input.end.offset,
    (lines) => {
      for (const result of next(lines)) {
        if (!result.ran) continue;
        if (!reading.turnCall(result.toolName, result.input).filesOnly)
          steps.push({ kind: "unobserved" });
        const textShown = reading.textShown(result);
        for (const call of reading.toolCalls(result.toolName, result.input, input.workingDirectory))
          if (call.kind === "read" && textShown) steps.push({ kind: "read", paths: call.paths });
          else if (call.kind === "write" && call.possible === true)
            steps.push({ kind: "unbounded_write" });
          else if (call.kind === "write" && result.error === null)
            steps.push({ kind: "unproven_write", paths: call.paths });
          else if (call.kind === "write" && result.error === false)
            steps.push({ kind: "write", paths: call.paths });
      }
    },
  );
  if (read === null) return { status: "unknown", reason: "transcript_unreadable" };
  if (!read.whole) return { status: "unknown", reason: "transcript_truncated" };
  return { status: "observed", steps };
}

/** The `loaded` of `terminal.turn.observed`: which selected sources the turn read itself. */
export type TerminalTurnLoaded =
  | {
      readonly origin: "agent_read";
      readonly status: "observed";
      readonly documentIds: readonly string[];
      readonly readCount: number;
    }
  | {
      readonly origin: "agent_read";
      readonly status: "unknown";
      readonly reason: TerminalTurnLoadedUnknownReason;
    };

/** The schema's bound on the selected sources one turn names as read. */
const LOADED_DOCUMENTS = 256;

/**
 * The selected sources whose text in `checkout` the turn read through a file tool, with how many
 * distinct paths such tools read in all. A source read only after the turn wrote it still counts:
 * when it was read is the governance check's question, not this one's.
 */
export function turnLoaded(
  steps: TurnFileSteps,
  selected: readonly { readonly path: string; readonly documentId: string }[],
  checkout: string,
): TerminalTurnLoaded {
  if (steps.status === "unknown")
    return { origin: "agent_read", status: "unknown", reason: steps.reason };
  const read = new Set(
    steps.steps.flatMap((step) => (step.kind === "read" ? step.paths.map((p) => resolve(p)) : [])),
  );
  const documentIds = [
    ...new Set(
      selected
        .filter((source) => read.has(resolve(checkout, source.path)))
        .map((source) => source.documentId),
    ),
  ].slice(0, LOADED_DOCUMENTS);
  return { origin: "agent_read", status: "observed", documentIds, readCount: read.size };
}
