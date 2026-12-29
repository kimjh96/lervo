// The current documents that name a file a tool call reads or writes, told at the first such call
// of a context (ADR-1022). An agent reads a file before it edits it, so this is the last place
// Lervo can name the document before the edit. It names paths only, holds no call, and claims no
// reading: whether the agent opens a document is judged from the turn's own calls.
import { resolve } from "node:path";

import {
  documentsNamingFile,
  readGoverningIndex,
  type KnowledgeDeliveryTrigger,
} from "@lervo/repository-knowledge";

import { isFile, isMarkdown, namedFileLine } from "./governing-preference.js";
import { answerLength } from "./terminal-call-selection.js";
import {
  MAXIMUM_GOVERNING_TOLD_PATHS,
  type TerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";

const HEADING =
  "Current documents that name a file this call reads or writes. Before you edit the file, read them; only their paths are given here:";
/** The notice's own bound: about eight files with one document each. */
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

/** The lines that fit in `room`, then the line that counts the others, when that fits too. */
function fittedNotice(
  files: readonly { path: string; line: string }[],
  room: number,
): { text: string | null; given: string[] } {
  const whole = [HEADING, ...files.map(({ line }) => line)].join("\n");
  if (whole.length <= room) return { text: whole, given: files.map(({ path }) => path) };
  const left = room - leftOutLine(files.length).length - "\n".length;
  let text = HEADING;
  const given: string[] = [];
  for (const { path, line } of files) {
    const next = `${text}\n${line}`;
    if (next.length > left) continue;
    text = next;
    given.push(path);
  }
  const rest = leftOutLine(files.length - given.length);
  if (given.length > 0) return { text: `${text}\n${rest}`, given };
  return { text: rest.length <= room ? rest : null, given };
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
  const files = paths.flatMap((path) => {
    const documents = documentsNamingFile(index, path);
    return documents.length === 0 ? [] : [{ path, line: namedFileLine({ path, documents }) }];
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
