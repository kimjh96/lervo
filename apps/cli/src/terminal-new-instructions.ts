// ADR-1219: what a session is told of instructions that were written after it began, or after the
// commit its folder stands on. The resident keeps what is new (`refreshNewInstructions`), so a hook
// reads one small file and never asks Git.
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { messageText } from "@lervo/message-catalog";
import { gitHeadFromFiles } from "@lervo/orchestrator";
import {
  INSTRUCTION_ENTRYPOINT_PATH,
  saysInstruction,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import {
  NEW_INSTRUCTION_DAYS,
  readNewInstructions,
  type NewInstructionRecord,
  type RecordedInstruction,
  type WithdrawnInstruction,
} from "@lervo/repository-knowledge-runtime";

import { terminalHookFailureRecord } from "./terminal-failure-cause.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import {
  mergeTerminalKnowledgeSession,
  readTerminalKnowledgeSession,
  type TerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";

/** The most characters the quoted texts take in one answer; the rest are named. */
const QUOTED_CHARACTERS = 2_000;
/** The most of one withdrawn statement that is quoted. */
const WITHDRAWN_CHARACTERS = 120;
const SHORT_COMMIT = 10;

export interface NewInstructionsNotice {
  readonly text: string;
  /** Counts the texts as told to this context, once the answer that carried them is out. */
  shown(): Promise<void>;
}

interface NewInstructionsSession {
  readonly evidenceRoot: string;
  /** The folder the session works in, which may stand on an older commit. */
  readonly executionRoot: string;
  readonly provider: TerminalIntegrationProvider;
  readonly providerSessionId: string;
}

/** What this context still has to be told. */
interface Untold {
  readonly texts: readonly RecordedInstruction[];
  readonly withdrawn: readonly WithdrawnInstruction[];
  readonly changed: NewInstructionRecord["changed"];
}

/** Null for a file that is not there; any other failure stands. */
function nullWhenAbsent(error: unknown): null {
  const { code } = error as NodeJS.ErrnoException;
  if (code === "ENOENT" || code === "ENOTDIR") return null;
  throw error;
}

const placeOf = ({ path, heading }: { readonly path: string; readonly heading: string }) =>
  heading === "" ? path : `${path} › ${heading}`;

/** A command stands on lines of its own, as the document writes it. */
const asWritten = (text: string) => (text.includes("\n") ? `\n${text}\n` : text);

const wordsOf = ({ statements }: RecordedInstruction) =>
  statements
    .map(({ text }) => asWritten(text))
    .join(" ")
    .replace(/ ?\n ?/gu, "\n")
    .trim();

/** Enough of a withdrawn statement to know it by, in its own words and lines; `…` marks the cut. */
const startOf = ({ text }: WithdrawnInstruction): string =>
  asWritten(
    text.length <= WITHDRAWN_CHARACTERS ? text : `${text.slice(0, WITHDRAWN_CHARACTERS)}…`,
  ).trimEnd();

/** Whether the folder's own instructions, which the provider reads at a start, say `statement`. */
async function ownInstructions(
  executionRoot: string,
): Promise<(place: { readonly path: string }, statement: string) => boolean> {
  const path = resolve(executionRoot, INSTRUCTION_ENTRYPOINT_PATH);
  const own = (await readFile(path, "utf8").catch(nullWhenAbsent)) ?? "";
  return (place, statement) =>
    place.path === INSTRUCTION_ENTRYPOINT_PATH && saysInstruction(own, statement);
}

/**
 * What the context was not told. A section with any new statement is told whole. A start leaves out
 * what the folder's own file says, whatever commit or branch the folder stands on.
 *
 * A withdrawn statement is told to the session that heard it and not yet that it ended, also when a
 * compaction came between, whose summary may still hold it; and to a context that was told nothing
 * yet and whose folder's own file still says it, because it has just read it there.
 */
async function untoldOf(
  record: NewInstructionRecord,
  { told, heard }: { readonly told: number | undefined; readonly heard: number | undefined },
  emptied: boolean,
  executionRoot: string,
): Promise<Untold> {
  const ownSays = await ownInstructions(executionRoot);
  const unread = (text: RecordedInstruction): RecordedInstruction => ({
    ...text,
    statements: text.statements.filter((statement) => !ownSays(text, statement.text)),
  });
  const untold = record.texts.filter(
    ({ statements }) => told === undefined || statements.some(({ sequence }) => sequence > told),
  );
  const heardOnly = ({ sequence, withdrawnSequence }: WithdrawnInstruction) =>
    heard !== undefined && sequence <= heard && withdrawnSequence > heard;
  return {
    texts: (emptied ? untold.map(unread) : untold).filter(
      ({ statements }) => statements.length > 0,
    ),
    withdrawn: record.withdrawn.filter(
      (statement) =>
        heardOnly(statement) || (told === undefined && ownSays(statement, statement.text)),
    ),
    changed: emptied ? record.changed : [],
  };
}

/** The line of one text, which says which of the files it names this folder does not have. */
async function textLine(text: RecordedInstruction, executionRoot: string): Promise<string> {
  const missing = await Promise.all(
    text.names.map(async (name) =>
      (await lstat(resolve(executionRoot, name)).catch(nullWhenAbsent)) === null ? [name] : [],
    ),
  );
  const names = missing.flat();
  return messageText("newInstructions.text", {
    place: placeOf(text),
    text: wordsOf(text),
    missing: names.length,
    names: names.join(", "),
  });
}

interface PlacedLine {
  readonly place: string;
  readonly line: string;
}

/** As many whole lines as fit in `room`, and the places of the others, once each. */
function fittingLines(placed: readonly PlacedLine[], room: number) {
  const lines: string[] = [];
  const left: string[] = [];
  let rest = room;
  for (const { place, line } of placed) {
    if (line.length > rest) left.push(place);
    else {
      lines.push(line);
      rest -= line.length;
    }
  }
  return { lines, rest, left: { count: left.length, places: [...new Set(left)].join("; ") } };
}

/** The new texts, then the withdrawn ones in the room those leave, each with what had none. */
async function quotedLines({ texts, withdrawn }: Untold, executionRoot: string): Promise<string[]> {
  const told = fittingLines(
    await Promise.all(
      texts.map(async (text) => ({
        place: placeOf(text),
        line: await textLine(text, executionRoot),
      })),
    ),
    QUOTED_CHARACTERS,
  );
  const ended = fittingLines(
    withdrawn.map((statement) => {
      const place = placeOf(statement);
      const values = { place, text: startOf(statement) };
      return { place, line: messageText("newInstructions.withdrawn", values) };
    }),
    told.rest,
  );
  return [
    ...told.lines,
    ...(told.left.count === 0 ? [] : [messageText("newInstructions.left", told.left)]),
    ...ended.lines,
    ...(ended.left.count === 0 ? [] : [messageText("newInstructions.withdrawnLeft", ended.left)]),
  ];
}

async function noticeText(
  record: NewInstructionRecord,
  untold: Untold,
  executionRoot: string,
): Promise<string | null> {
  const { texts, withdrawn, changed } = untold;
  if (texts.length + withdrawn.length + changed.length === 0) return null;
  const folder = await gitHeadFromFiles(executionRoot);
  const revision = record.revision.slice(0, SHORT_COMMIT);
  const from = { days: NEW_INSTRUCTION_DAYS, branch: record.branch, revision };
  return [
    folder === undefined
      ? messageText("newInstructions.headFolderUnknown", from)
      : messageText("newInstructions.head", { ...from, folder: folder.slice(0, SHORT_COMMIT) }),
    ...(await quotedLines(untold, executionRoot)),
    ...(changed.length === 0
      ? []
      : [
          messageText("newInstructions.changed", {
            documents: changed.map(({ path, sections }) => `${path} (${sections})`).join(", "),
            since: record.since.slice(0, SHORT_COMMIT),
            revision,
          }),
        ]),
  ].join("\n");
}

/**
 * What to tell this context of the new instructions, or null. An `emptied` context is told all of
 * them again, because what it was told went with it; any other only what came since. Nothing to tell
 * counts as told, so that the next prompt does not take the session for one that never heard.
 */
export async function newInstructionsNotice(
  session: NewInstructionsSession & { readonly emptied: boolean },
): Promise<NewInstructionsNotice | null> {
  const { evidenceRoot, executionRoot, emptied } = session;
  const record = await readNewInstructions(evidenceRoot);
  if (record === null) return null;
  const kept = await stateOf(session);
  // The start's knowledge forgot this with the context; where that failed, a start that then has no
  // room for the notice would leave the next prompt a context that seems to hold it.
  if (emptied && kept.newInstructionsToldThrough !== undefined) await keepTold(session, {});
  const told = emptied ? undefined : kept.newInstructionsToldThrough;
  const heard = kept.newInstructionsHeardThrough;
  // Spares most prompts the reads below and a write of the session's state.
  if (told === record.sequence) return null;
  const text = await noticeText(
    record,
    await untoldOf(record, { told, heard }, emptied, executionRoot),
    executionRoot,
  );
  const shown = () =>
    keepTold(session, {
      newInstructionsToldThrough: record.sequence,
      newInstructionsHeardThrough: record.sequence,
    });
  if (text !== null) return { text, shown };
  await shown();
  return null;
}

/**
 * The notice of a session start, asked for after its base block, whose knowledge forgot what an
 * emptied context was told.
 */
export const newInstructionsAtStart = ({
  deadline,
  ...session
}: NewInstructionsSession & {
  readonly emptied: boolean;
  readonly deadline: number;
}): Promise<NewInstructionsNotice | null> =>
  withinTerminalDeadline(deadline, "new_instructions", () => newInstructionsNotice(session));

/** What a prompt says in place of new instructions it could not read, each time it cannot. */
export const newInstructionsUnread = (error: unknown): NewInstructionsNotice => ({
  text: messageText("newInstructions.unread", { code: codeOf(error) }),
  shown: async () => {},
});

/** The hook's own line when what a start told could not be counted as told. */
export const newInstructionsToldAgain = (error: unknown): string =>
  `${messageText("newInstructions.toldAgain", { code: codeOf(error) })}\n`;

function codeOf(error: unknown): string {
  const { failureReason, failureCause } = terminalHookFailureRecord(error);
  return failureCause?.code ?? failureReason;
}

const stateOf = ({ evidenceRoot, provider, providerSessionId }: NewInstructionsSession) =>
  readTerminalKnowledgeSession(evidenceRoot, provider, providerSessionId);

/** Keeps what this context was told and the session heard; `{}` takes back the context's part. */
async function keepTold(
  session: NewInstructionsSession,
  told: Pick<
    TerminalKnowledgeSession,
    "newInstructionsHeardThrough" | "newInstructionsToldThrough"
  >,
): Promise<void> {
  const { evidenceRoot, provider, providerSessionId } = session;
  const before = await stateOf(session);
  const { newInstructionsToldThrough: _context, ...others } = before;
  const after = { ...others, ...told };
  await mergeTerminalKnowledgeSession(evidenceRoot, provider, providerSessionId, { before, after });
}
