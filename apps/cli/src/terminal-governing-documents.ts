// The canonical documents that name a file a tool call reads or writes, told at the first such call
// of a context (ADR-1022). An agent reads a file before it edits it, so this is the last place
// Lervo can name the document before the edit. It names paths only, holds no call, and claims no
// reading: whether the agent opens a document is judged from the turn's own calls.
import { documentsNamingFile, type KnowledgeDeliveryTrigger } from "@lervo/repository-knowledge";

import { isMarkdown, namedFileLine } from "./governing-preference.js";
import {
  MAXIMUM_GOVERNING_TOLD_PATHS,
  type TerminalKnowledgeSession,
} from "./terminal-knowledge-session.js";
import { readGoverningIndex } from "./turn-governance.js";

const HEADING =
  "Canonical documents that name a file this call reads or writes. Before you edit the file, read them; only their paths are given here:";
/** The notice's own bound: about eight files with one document each. */
const MAXIMUM_NOTICE_CHARACTERS = 1_500;
const SEPARATOR_CHARACTERS = "\n\n".length;

/** The files the call's own reads and writes name; a directory names no file. */
function namedFiles(triggers: readonly KnowledgeDeliveryTrigger[]): string[] {
  const paths = triggers.flatMap((trigger) =>
    trigger.kind === "read" || trigger.kind === "write" ? trigger.paths : [],
  );
  return [...new Set(paths)].filter((path) => !path.endsWith("/") && !isMarkdown(path));
}

/**
 * The notice for files this context was not told about yet, and the session that remembers it; null
 * when no document names one, no index is stored, or the answer has no room. A file that did not
 * fit is not remembered, so its next call names its documents.
 */
export async function governingDocumentsNotice(input: {
  evidenceRoot: string;
  triggers: readonly KnowledgeDeliveryTrigger[];
  session: TerminalKnowledgeSession;
  /** The characters the answer has left, the separator before this notice included. */
  characterLimit: number;
}): Promise<{ text: string; session: TerminalKnowledgeSession } | null> {
  const told = input.session.governingToldPaths ?? [];
  const files = namedFiles(input.triggers).filter((path) => !told.includes(path));
  if (files.length === 0) return null;
  const index = await readGoverningIndex(input.evidenceRoot);
  if (index === null) return null;
  const room = Math.min(MAXIMUM_NOTICE_CHARACTERS, input.characterLimit - SEPARATOR_CHARACTERS);
  let text = HEADING;
  const given: string[] = [];
  for (const path of files) {
    const documents = documentsNamingFile(index, path);
    if (documents.length === 0) continue;
    const next = `${text}\n${namedFileLine({ path, documents })}`;
    if (next.length > room) continue;
    text = next;
    given.push(path);
  }
  if (given.length === 0) return null;
  return {
    text,
    session: {
      ...input.session,
      governingToldPaths: [...told, ...given].slice(-MAXIMUM_GOVERNING_TOLD_PATHS),
    },
  };
}
