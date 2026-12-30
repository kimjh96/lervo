// The current documents that name a file a tool call reads or writes, told at the first such call
// of a context (ADR-1022). An agent reads a file before it edits it, so this is the last place
// Lervo can name the document before the edit. It gives the line that names the file and the words around
// the name, holds no call, and claims no reading: whether the agent opens a document is judged from the
// turn's own calls.
import { resolve } from "node:path";

import { readGoverningIndex, type KnowledgeDeliveryTrigger } from "@lervo/repository-knowledge";

import { isFile, isMarkdown, namedFileLine, namedFileReader } from "./governing-preference.js";
import { answerLength } from "./terminal-call-selection.js";
import {
  MAXIMUM_GOVERNING_TOLD_PATHS,
  type TerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";

const HEADING =
  "What current documents say of a file this call reads or writes. Open them at the line before you edit the file; a condition or an exception may stand beside it:";
/** The notice's own bound: about four files with words, or eight with places alone. */
const MAXIMUM_NOTICE_CHARACTERS = 1_500;
const SEPARATOR_CHARACTERS = "\n\n".length;

/**
 * The files the call's own reads and writes name; a directory names no file. A command's words
 * reach a trigger as paths, and a document that writes the folder `pr/` names `pr`, so a word
 * counts only when it is a file of the checkout. A certain write may be about to make its file.
 */
function namedFiles(
  executionRoot: string,
  triggers: readonly KnowledgeDeliveryTrigger[],
  told: readonly string[],
): string[] {
  const paths = triggers.flatMap((trigger) => {
    if (trigger.kind !== "read" && trigger.kind !== "write") return [];
    const mayMake = trigger.kind === "write" && trigger.possible !== true;
    return trigger.paths.filter(
      (path) =>
        !path.endsWith("/") &&
        !isMarkdown(path) &&
        !told.includes(path) &&
        (mayMake || isFile(resolve(executionRoot, path))),
    );
  });
  return [...new Set(paths)];
}

/** What the answer says when documents name more files than it has room for. */
const leftOutLine = (files: number) =>
  `governing_documents_left_out: ${files} file${files === 1 ? "" : "s"} of this call named by current documents did not fit in this answer. The next call on such a file names its documents; \`lervo knowledge query "<purpose and path>"\` names them now.`;

/** One file's line, with the words of its first document and without. */
interface FileLines {
  path: string;
  whole: string;
  short: string;
}

/**
 * The lines that fit in `room`, then the line that counts the others, when that fits too. Every
 * file's places come before any file's words, so words never leave a file out.
 */
function fittedNotice(
  files: readonly FileLines[],
  room: number,
): { text: string | null; given: string[] } {
  const length = (lines: readonly string[]) => lines.join("\n").length;
  const fits = (lines: readonly string[], left: number) => length([HEADING, ...lines]) <= left;
  const allFit = fits(
    files.map(({ short }) => short),
    room,
  );
  const left = allFit ? room : room - leftOutLine(files.length).length - "\n".length;
  const lines: string[] = [];
  const given: FileLines[] = [];
  for (const file of files)
    if (fits([...lines, file.short], left)) {
      lines.push(file.short);
      given.push(file);
    }
  given.forEach(({ whole }, at) => {
    if (fits(lines.with(at, whole), left)) lines[at] = whole;
  });
  const paths = given.map(({ path }) => path);
  if (allFit) return { text: [HEADING, ...lines].join("\n"), given: paths };
  const rest = leftOutLine(files.length - given.length);
  if (given.length > 0) return { text: [HEADING, ...lines, rest].join("\n"), given: paths };
  return { text: rest.length <= room ? rest : null, given: paths };
}

/**
 * The notice for files this context was not told about yet, and the session that remembers it; null
 * when no document names one or no index is stored. A file that did not fit is not remembered, so
 * its next call names its documents. It is counted in the session, and said in the answer unless
 * the answer has no room even for that, when `text` is null.
 */
export function governingDocumentsNotice(input: {
  evidenceRoot: string;
  /** The checkout the call works in, whose files the triggers' paths are relative to. */
  executionRoot: string;
  triggers: readonly KnowledgeDeliveryTrigger[];
  session: TerminalKnowledgeSession;
  /** Where the answer's text ends at most, and the texts it already carries before this notice. */
  characterLimit: number;
  before: readonly string[];
}): { text: string | null; session: TerminalKnowledgeSession } | null {
  const told = input.session.governingToldPaths ?? [];
  const paths = namedFiles(input.executionRoot, input.triggers, told);
  if (paths.length === 0) return null;
  const index = readGoverningIndex(input.evidenceRoot, { paths });
  if (index === null) return null;
  const namedFile = namedFileReader(input.executionRoot, index);
  const files = paths.flatMap((path) => {
    const named = namedFile(path);
    if (named === null) return [];
    return [{ path, whole: namedFileLine(named, "whole"), short: namedFileLine(named, "short") }];
  });
  if (files.length === 0) return null;
  const { text, given } = fittedNotice(
    files,
    Math.min(
      MAXIMUM_NOTICE_CHARACTERS,
      input.characterLimit - answerLength(input.before) - SEPARATOR_CHARACTERS,
    ),
  );
  const leftOut = files.length - given.length;
  const { session } = input;
  return {
    text,
    session: {
      ...session,
      ...(given.length === 0
        ? {}
        : { governingToldPaths: [...told, ...given].slice(-MAXIMUM_GOVERNING_TOLD_PATHS) }),
      ...(leftOut === 0
        ? {}
        : { governingLeftOutCount: (session.governingLeftOutCount ?? 0) + leftOut }),
    },
  };
}
