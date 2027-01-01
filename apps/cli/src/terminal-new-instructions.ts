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
} from "@lervo/repository-knowledge-runtime";

import { terminalHookFailureRecord } from "./terminal-failure-cause.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import {
  mergeTerminalKnowledgeSession,
  readTerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";

/** The most characters the quoted texts take in one answer; the rest are named. */
const QUOTED_CHARACTERS = 2_000;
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
  readonly withdrawn: readonly RecordedInstruction[];
  readonly changed: NewInstructionRecord["changed"];
}

/** Null for a file that is not there; any other failure stands. */
function nullWhenAbsent(error: unknown): null {
  const { code } = error as NodeJS.ErrnoException;
  if (code === "ENOENT" || code === "ENOTDIR") return null;
  throw error;
}

const placeOf = ({ path, heading }: RecordedInstruction) =>
  heading === "" ? path : `${path} › ${heading}`;

/** A command stands on lines of its own, as the document writes it. */
const wordsOf = ({ statements }: RecordedInstruction) =>
  statements
    .map((statement) => (statement.includes("\n") ? `\n${statement}\n` : statement))
    .join(" ")
    .replace(/ ?\n ?/gu, "\n")
    .trim();

/**
 * The texts without what the folder's own instructions say already, which the provider reads at a
 * start. What the folder's file lacks is told, whatever commit or branch the folder stands on.
 */
async function unreadHere(
  texts: readonly RecordedInstruction[],
  executionRoot: string,
): Promise<RecordedInstruction[]> {
  const own =
    (await readFile(resolve(executionRoot, INSTRUCTION_ENTRYPOINT_PATH), "utf8").catch(
      nullWhenAbsent,
    )) ?? "";
  return texts.flatMap((text) => {
    if (text.path !== INSTRUCTION_ENTRYPOINT_PATH) return [text];
    const statements = text.statements.filter((statement) => !saysInstruction(own, statement));
    return statements.length === 0 ? [] : [{ ...text, statements }];
  });
}

async function untoldOf(
  record: NewInstructionRecord,
  told: number | undefined,
  emptied: boolean,
  executionRoot: string,
): Promise<Untold> {
  const texts = record.texts.filter(({ sequence }) => told === undefined || sequence > told);
  return {
    texts: emptied ? await unreadHere(texts, executionRoot) : texts,
    withdrawn: record.withdrawn.filter(
      ({ sequence, withdrawnSequence }) =>
        told !== undefined && sequence <= told && withdrawnSequence > told,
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

/** As many whole lines as fit, and the places of the others. */
async function quotedLines(texts: readonly RecordedInstruction[], executionRoot: string) {
  const lines: string[] = [];
  const left: string[] = [];
  let room = QUOTED_CHARACTERS;
  for (const text of texts) {
    const line = await textLine(text, executionRoot);
    if (line.length > room) left.push(placeOf(text));
    else {
      lines.push(line);
      room -= line.length;
    }
  }
  return left.length === 0
    ? lines
    : [
        ...lines,
        messageText("newInstructions.left", { count: left.length, places: left.join("; ") }),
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
    ...(await quotedLines(texts, executionRoot)),
    ...withdrawn.map((text) =>
      messageText("newInstructions.withdrawn", { place: placeOf(text), text: wordsOf(text) }),
    ),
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
  const { newInstructionsToldThrough } = await stateOf(session);
  const told = emptied ? undefined : newInstructionsToldThrough;
  // Spares most prompts the reads below and a write of the session's state.
  if (told === record.sequence) return null;
  const text = await noticeText(
    record,
    await untoldOf(record, told, emptied, executionRoot),
    executionRoot,
  );
  const shown = () => countTold(session, record.sequence);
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

async function countTold(session: NewInstructionsSession, sequence: number): Promise<void> {
  const { evidenceRoot, provider, providerSessionId } = session;
  const before = await stateOf(session);
  const after = { ...before, newInstructionsToldThrough: sequence };
  await mergeTerminalKnowledgeSession(evidenceRoot, provider, providerSessionId, { before, after });
}
