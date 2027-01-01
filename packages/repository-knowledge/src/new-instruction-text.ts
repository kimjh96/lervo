// ADR-1219: what the instruction entrypoint and the documents it links say now that they did not say
// at an earlier commit. An agent that began before a rule was written, or whose folder stands on an
// older commit, has read none of it. This finds the text; it reads no file and no Git.
import { fromMarkdown } from "mdast-util-from-markdown";

import { parseDocumentHeader } from "./document-header-grammar.js";
import { extractDocumentReferences } from "./document-references.js";

interface PositionedNode {
  type: string;
  children?: PositionedNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

/** One sentence, table row, or code block, and where in its section it stands. */
interface Statement {
  readonly heading: string;
  /** Which of its section's top-level blocks holds it, from 0. */
  readonly block: number;
  readonly code: boolean;
  readonly text: string;
}

/** The new text of one section, as the document writes it, with the words of a link and no address. */
export interface NewInstructionText {
  readonly path: string;
  readonly heading: string;
  readonly statements: readonly string[];
  /** What the text's commands name as a file; whether the repository has it is not checked here. */
  readonly names: readonly string[];
}

/** How many sections of a linked document say something new, beside the ones quoted. */
export interface ChangedInstructionSections {
  readonly path: string;
  readonly sections: number;
}

const SENTENCES = new Intl.Segmenter("en", { granularity: "sentence" });
const FRONT_MATTER = /^---\n[\s\S]*?\n---(?:\n|$)/u;
const TABLE_ROW = /^\s*\|/u;
const LINK = /\[([^\]]*)\]\([^)]*\)/gu;
const EMPHASIS = /\*{1,3}|(?<![\p{L}\p{N}])_{1,3}|_{1,3}(?![\p{L}\p{N}])/gu;
/** The end of an emphasis whose sentence ended inside it; the segmenter puts it in the next one. */
const CLOSED_EMPHASIS = /^(\*{1,3}|_{1,3})(?:\s+|$)/u;
const FILE = /^(?:[\w.@-]+\/)+[\w.@-]+\.\w+$/u;
const ONLY_A_LINK = /^\[[^\]]*\]\([^)]*\)\.?$/u;

/** The words of a text, apart from its emphasis, its line wrapping, and where its links lead. */
function wordsOf(text: string): string {
  return text.replace(LINK, "$1").replace(EMPHASIS, "").replace(/\s+/gu, " ").trim();
}

/** Whether `content` says `statement`, however it wraps its lines or emphasizes the words. */
export function saysInstruction(content: string, statement: string): boolean {
  return wordsOf(content).includes(wordsOf(statement));
}

/** The body of a document: no front matter, and no header line that states a status or relation. */
function bodyOf(path: string, content: string): string {
  const { statusLine, targets } = parseDocumentHeader({ path, content });
  const header = new Set([statusLine, ...targets.map(({ line }) => line)]);
  return content
    .split(/\r?\n/u)
    .map((line, index) => (header.has(index + 1) ? "" : line))
    .join("\n")
    .replace(FRONT_MATTER, "");
}

/** The sentences of a paragraph, or the rows of a table, as they are written. */
function sentencesOf(source: string): string[] {
  const lines = source.split("\n");
  if (lines.some((line) => TABLE_ROW.test(line))) return lines.map((line) => line.trim());
  const sentences: string[] = [];
  for (const { segment } of SENTENCES.segment(source.replace(/\s+/gu, " "))) {
    const closed = CLOSED_EMPHASIS.exec(segment);
    const before = sentences.length - 1;
    if (closed !== null && before >= 0) sentences[before] += closed[1]!;
    const text = (
      closed !== null && before >= 0 ? segment.slice(closed[0].length) : segment
    ).trim();
    if (text !== "") sentences.push(text);
  }
  return sentences;
}

function statementsOf(path: string, content: string): Statement[] {
  const body = bodyOf(path, content);
  const found: Statement[] = [];
  let heading = "";
  let block = -1;
  const sourceOf = ({ position }: PositionedNode) =>
    body.slice(position?.start.offset ?? 0, position?.end.offset ?? 0);
  const read = (node: PositionedNode): void => {
    const code = node.type === "code";
    if (!code && node.type !== "paragraph") return (node.children ?? []).forEach(read);
    const texts = code ? [sourceOf(node)] : sentencesOf(sourceOf(node));
    found.push(...texts.map((text) => ({ heading, block, code, text })));
  };
  for (const node of (fromMarkdown(body) as PositionedNode).children ?? []) {
    if (node.type === "heading") {
      heading = wordsOf((node.children ?? []).map(sourceOf).join(""));
      block = -1;
    } else {
      block += 1;
      read(node);
    }
  }
  return found;
}

/** The Markdown documents the instruction entrypoint links or names, once each. */
export function linkedInstructionDocuments(entry: {
  readonly path: string;
  readonly content: string;
}): string[] {
  const targets = extractDocumentReferences({
    ...entry,
    accept: ({ target }) => target.endsWith(".md") && target !== entry.path,
  }).map(({ target }) => target);
  return [...new Set(targets)];
}

/** Everything the earlier documents said, under whatever path, so that moved text is not new. */
function saidBefore(before: ReadonlyMap<string, string>) {
  const words = new Set<string>();
  const headings = new Set<string>();
  for (const [path, content] of before)
    for (const { heading, text } of statementsOf(path, content)) {
      headings.add(heading);
      words.add(wordsOf(text));
    }
  return { words, headings };
}

function sectionsOf(statements: readonly Statement[]): Map<string, Statement[]> {
  const sections = new Map<string, Statement[]>();
  for (const statement of statements)
    sections.set(statement.heading, [...(sections.get(statement.heading) ?? []), statement]);
  return sections;
}

/** A new section's first block, and the code right after it, which is mostly the command to run. */
const opensSection = ({ block, code }: Statement) => block === 0 || (block === 1 && code);

/**
 * What `now` says that `before` did not. All new text of the entrypoint is quoted, because it is
 * what agents are told to follow. Of a linked document, a new section is quoted by its heading, its
 * first block, and the code after it; new text in a section that was there is counted only. In ten
 * days that was 35,000 characters, nearly all of it on how something works.
 */
export function newInstructionText(input: {
  readonly entryPath: string;
  readonly before: ReadonlyMap<string, string>;
  readonly now: ReadonlyMap<string, string>;
}): { texts: NewInstructionText[]; changed: ChangedInstructionSections[] } {
  const said = saidBefore(input.before);
  const isNew = ({ text }: Statement) => !said.words.has(wordsOf(text)) && !ONLY_A_LINK.test(text);
  const texts: NewInstructionText[] = [];
  const changed: ChangedInstructionSections[] = [];
  for (const [path, content] of input.now) {
    const entry = path === input.entryPath;
    let sections = 0;
    for (const [heading, statements] of sectionsOf(statementsOf(path, content))) {
      const fresh = statements.filter(isNew);
      const quoted = entry ? fresh : said.headings.has(heading) ? [] : fresh.filter(opensSection);
      if (quoted.length > 0) texts.push(quotedText(path, heading, quoted));
      else if (fresh.length > 0) sections += 1;
    }
    if (sections > 0) changed.push({ path, sections });
  }
  return { texts, changed };
}

function quotedText(
  path: string,
  heading: string,
  quoted: readonly Statement[],
): NewInstructionText {
  const names = quoted
    .flatMap(({ code, text }) => (code ? [text] : codeSpansOf(text)))
    .flatMap(filesIn);
  return {
    path,
    heading,
    statements: quoted.map(({ code, text }) => (code ? text : text.replace(LINK, "$1"))),
    names: [...new Set(names)],
  };
}

const codeSpansOf = (text: string) => [...text.matchAll(/`([^`]+)`/gu)].map(([, code]) => code!);
/** The words of a command that are written like a file under a folder. */
const filesIn = (code: string) => code.split(/\s+/u).filter((word) => FILE.test(word));
