// What a closing turn read and wrote, in order, from its stretch of the provider's transcript
// (ADR-0852, section 5, as ADR-0874 amends it). Each call is judged with its recorded result: a
// call with no result or a refused one read and wrote nothing. A call read a selected source when
// the text it returned to the model shows that source's lines (terminal-turn-shown-text.ts),
// whatever tool it was, and a file tool read a file when the adapter declares its result shows the
// text of the files it reads. An error result, a search that shows names or a count, and a command
// whose output shows no run of a source's lines read nothing: the model saw only what came back. A
// file tool's write counts only when the provider marked its result as no error; one marked an
// error wrote nothing. A file tool's write whose result carries no mark is an `unproven_write` step,
// a point where its paths may have been written. A possible write (ADR-0860), a program the hook
// held for the rules for an edit, is an `unbounded_write` step whatever its result, since a command
// that failed may still have written: the words it names do not bound what it wrote, as with
// `prettier --write .` or `pnpm format`, so it is a point where any path may have been written. A
// call's shown read follows its own writes, since its output came after it ran. The whole stretch
// is read in bounded chunks of whole lines: the adapter's reader keeps a call until the chunk that
// records its result, so chunks give the steps the whole stretch does. A turn whose stretch cannot
// be read whole is `unknown` with why, never an empty or partial list.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { TerminalTurnLoadedUnknownReason } from "@lervo/schemas";
import { partsNaming, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import {
  readTurnTranscriptChunks,
  type TranscriptPosition,
} from "@lervo/repository-knowledge-runtime";

import { knowledgeReading } from "./terminal-knowledge-reading.js";
import { type ShownIn, shownSources } from "./terminal-turn-shown-text.js";

/**
 * A call showed the whole of a source's part that names a changed path and says something of it, or
 * may have shown it: cut short, inside other text, only the line that names the path, or a part that
 * only introduces or lists (ADR-1132). It is no read of the source.
 */
export interface PartReadStep {
  readonly kind: "part_read" | "possible_part_read";
  /** The source, absolute. */
  readonly source: string;
  /** The changed path the part names, repository-relative. */
  readonly names: string;
}

/**
 * One call of the turn: the absolute paths whose text it showed the model, whose text it may have
 * shown only inside other text or cut short, that it is proven to have written, or that it may have
 * written without proof; a call that may have written any path; or one that showed a source's part.
 */
export type TurnFileStep =
  | {
      readonly kind: "read" | "possible_read" | "write" | "unproven_write";
      readonly paths: readonly string[];
    }
  | { readonly kind: "unbounded_write" }
  | PartReadStep;

export type TurnFileSteps =
  | {
      readonly status: "observed";
      readonly steps: readonly TurnFileStep[];
      /**
       * The absolute paths of the given sources whose text could not be read, or has no line long
       * enough to count, in all or in the part that names a changed path: what calls returned
       * cannot show that such a source, or that part, was not read.
       */
      readonly unjudged: readonly string[];
    }
  | { readonly status: "unknown"; readonly reason: TerminalTurnLoadedUnknownReason };

/**
 * The turn's file steps from `start` to `end` of its transcript. `start` is null when neither the
 * turn nor where it starts is proven, and the steps are then unknown. `sources` are the absolute
 * paths of the selected sources whose shown text counts as a read. `changed` are the paths the turn
 * changed: a source's part that names one is looked for apart, and is no read of the source.
 */
export async function turnFileSteps(input: {
  provider: TerminalIntegrationProvider;
  start: TranscriptPosition | null;
  end: TranscriptPosition | null;
  workingDirectory: string;
  sources: readonly string[];
  changed: readonly string[];
}): Promise<TurnFileSteps> {
  const reading = knowledgeReading(input.provider);
  const next = reading?.turnToolResultReader?.();
  if (reading === null || next === undefined)
    return { status: "unknown", reason: "no_turn_reading" };
  if (input.start === null || input.end === null || input.start.path !== input.end.path)
    return { status: "unknown", reason: "turn_start_unknown" };
  const texts = await Promise.all(
    [...new Set(input.sources)].map(async (path) => ({ path, text: await sourceText(path) })),
  );
  // A part stands under a key of its own, so its lines never count for its source, and the line of it
  // that names the path under another. All are looked for in one pass over what the calls returned.
  const parts = new Map<string, LookedForPart>();
  const looked = texts.flatMap(({ path, text }) => {
    if (text === null) return [];
    const named = input.changed.flatMap((names) =>
      partsNaming(text, names).flatMap((part) => {
        const looksFor = (looked: string, proves: boolean, all: boolean) => {
          const key = `${path}\n${parts.size}`;
          parts.set(key, { source: path, names, proves, all });
          return { path: key, text: looked, whole: true };
        };
        const whole = looksFor(part.text, part.says, true);
        return part.line === part.text ? [whole] : [whole, looksFor(part.line, false, false)];
      }),
    );
    return [{ path, text }, ...named];
  });
  const shown = shownSources(looked);
  const unreadable = texts.flatMap(({ path, text }) => (text === null ? [path] : []));
  const steps: TurnFileStep[] = [];
  const read = await readTurnTranscriptChunks(
    input.start.path,
    input.start.offset,
    input.end.offset,
    (lines) => {
      for (const result of next(lines)) {
        if (!result.ran) continue;
        const textShown = reading.textShown(result);
        for (const call of reading.toolCalls(result.toolName, result.input, input.workingDirectory))
          if (call.kind === "read" && textShown) steps.push({ kind: "read", paths: call.paths });
          else if (call.kind === "write" && call.possible === true)
            steps.push({ kind: "unbounded_write" });
          else if (call.kind === "write" && result.error === null)
            steps.push({ kind: "unproven_write", paths: call.paths });
          else if (call.kind === "write" && result.error === false)
            steps.push({ kind: "write", paths: call.paths });
        const found = shown.shownIn(result.output);
        steps.push(...shownSteps(found, parts));
      }
    },
  );
  if (read === null) return { status: "unknown", reason: "transcript_unreadable" };
  if (!read.whole) return { status: "unknown", reason: "transcript_truncated" };
  const unjudged = new Set([
    ...unreadable,
    ...shown.unjudged.flatMap((key) => {
      const part = parts.get(key);
      if (part === undefined) return [key];
      return part.all ? [part.source] : [];
    }),
  ]);
  return { status: "observed", steps, unjudged: [...unjudged].sort() };
}

/** A part of a source that calls are searched for. */
interface LookedForPart {
  readonly source: string;
  readonly names: string;
  /** Whether showing it shows what the source says there of the path. */
  readonly proves: boolean;
  /** Whether it is all of the part, and not only its line that names the path. */
  readonly all: boolean;
}

/** The steps of what one result showed: its sources together, then each part it names once. */
function shownSteps(found: ShownIn, parts: ReadonlyMap<string, LookedForPart>): TurnFileStep[] {
  const sources = (keys: readonly string[], kind: "read" | "possible_read"): TurnFileStep[] => {
    const paths = keys.filter((key) => !parts.has(key));
    return paths.length === 0 ? [] : [{ kind, paths }];
  };
  const named = new Map<string, PartReadStep>();
  for (const [keys, whole] of [
    [found.shown, true],
    [found.possible, false],
  ] as const)
    for (const key of keys) {
      const part = parts.get(key);
      if (part === undefined) continue;
      const { source, names } = part;
      const read = whole && part.proves;
      const known = `${source}\n${names}`;
      if (read || !named.has(known))
        named.set(known, { kind: read ? "part_read" : "possible_part_read", source, names });
    }
  return [
    ...sources(found.shown, "read"),
    ...sources(found.possible, "possible_read"),
    ...named.values(),
  ];
}

/** A source's text, or null when it cannot be read, such as a file the turn removed. */
async function sourceText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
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
 * The selected sources whose text in `checkout` a call of the turn showed the model, with how many
 * distinct paths its calls showed in all. A source read only after the turn wrote it still counts:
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
