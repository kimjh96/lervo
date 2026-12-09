// ADR-0809: a canonical repository document section an owner rule takes its content from. The
// owner's words point at the section ("follow this section"), the section holds the obligations,
// and the repository document stays canonical: a rule records only the section's path, heading,
// and content hash, and is judged again when the section's bytes change.
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";

import { fromMarkdown } from "mdast-util-from-markdown";

import { sha256 } from "./integrity.js";

/** A section an intake request cites: a Markdown document and one heading in it. */
export interface CitedSection {
  /** Repository-relative POSIX path of a Markdown document. */
  path: string;
  /**
   * The heading's text, or the trailing part of its heading path (ancestors and itself joined with
   * " > ") long enough to name one heading when the text repeats.
   */
  heading: string;
}

/** A cited section as the repository holds it now. */
export interface CitedSectionText extends CitedSection {
  /** The section from its heading line up to the next heading of the same or a higher level. */
  text: string;
  contentHash: string;
}

/** Why a cited section could not be read; nothing is stored for a request that cites it. */
export type CitedSectionRefusal =
  "cited_section_invalid" | "cited_section_not_found" | "cited_sections_too_large";

export const MAXIMUM_CITED_SECTIONS = 8;
/**
 * The sections are grounded with the owner's quotes in one request, which the grounding contract
 * bounds at 16 KiB; 12 KiB of sections leaves room for eight quoted sentences.
 */
export const CITED_SECTIONS_MAXIMUM_BYTES = 12 * 1024;
/**
 * A cited document is read whole to find its heading, and the resident reads it each cycle to see
 * whether the section changed, so a larger file is refused before it is read.
 */
export const CITED_DOCUMENT_MAXIMUM_BYTES = 512 * 1024;
const MAXIMUM_HEADING_LENGTH = 300;

function validPath(path: string): boolean {
  if (path.trim() !== path || path === "" || isAbsolute(path) || path.includes("\\")) return false;
  const normal = posix.normalize(path);
  return (
    normal === path &&
    !normal.startsWith("../") &&
    !normal.split("/").some((part) => part.startsWith(".")) &&
    normal.endsWith(".md")
  );
}

/** The `citedSections` of an intake request: one to eight sections, or none. */
export function parseCitedSections(value: unknown): CitedSection[] {
  if (value === undefined) return [];
  const message = `Instruction intake citedSections is one to ${MAXIMUM_CITED_SECTIONS} {path,heading} sections of repository Markdown documents.`;
  if (!Array.isArray(value) || value.length < 1 || value.length > MAXIMUM_CITED_SECTIONS)
    throw new Error(message);
  return value.map((item: unknown) => {
    const entry = item as Record<string, unknown> | null;
    if (
      entry === null ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      Object.keys(entry).some((key) => key !== "path" && key !== "heading") ||
      typeof entry.path !== "string" ||
      typeof entry.heading !== "string" ||
      entry.heading.trim() === "" ||
      entry.heading.length > MAXIMUM_HEADING_LENGTH
    )
      throw new Error(message);
    return { path: entry.path, heading: entry.heading.trim() };
  });
}

interface MarkdownNode {
  type: string;
  depth?: number;
  value?: string;
  children?: MarkdownNode[];
  position?: { start?: { offset?: number } };
}

function nodeText(node: MarkdownNode): string {
  if (typeof node.value === "string") return node.value;
  return (node.children ?? []).map(nodeText).join("");
}

const collapsed = (text: string): string => text.replace(/\s+/gu, " ").trim();

/**
 * The section under the one heading `heading` names, by its whole heading path or a trailing part
 * of it; null when no heading or more than one matches.
 */
export function citedSectionText(content: string, heading: string): string | null {
  const wanted = collapsed(heading);
  const headings = ((fromMarkdown(content) as MarkdownNode).children ?? []).filter(
    (node) => node.type === "heading",
  );
  const stack: Array<{ depth: number; title: string }> = [];
  const described = headings.map((node) => {
    const depth = node.depth ?? 0;
    const title = collapsed(nodeText(node));
    while (stack.length > 0 && stack.at(-1)!.depth >= depth) stack.pop();
    const path = [...stack.map((item) => item.title), title].join(" > ");
    stack.push({ depth, title });
    return { depth, title, path, start: node.position?.start?.offset ?? -1 };
  });
  // The whole path first, then its trailing headings ("Tests > Split signals" under an H1).
  const exact = described.filter((item) => item.path === wanted);
  const matches =
    exact.length > 0 ? exact : described.filter((item) => item.path.endsWith(` > ${wanted}`));
  if (matches.length !== 1 || matches[0]!.start < 0) return null;
  const selected = matches[0]!;
  const next = described.find(
    (item) => item.start > selected.start && item.depth <= selected.depth,
  );
  return content.slice(selected.start, next?.start ?? content.length).trimEnd();
}

export function citedSectionHash(text: string): string {
  return sha256(text);
}

/**
 * The document the path names once every link on the way is followed, when it is a regular file
 * that still meets the path rules inside the repository; a link can name any file, so only the
 * resolved path is judged.
 */
async function citedDocument(
  repositoryRoot: string,
  path: string,
): Promise<{ file: string } | { refusal: CitedSectionRefusal }> {
  if (!validPath(path)) return { refusal: "cited_section_invalid" };
  let root: string;
  let file: string;
  try {
    root = await realpath(repositoryRoot);
    file = await realpath(resolve(repositoryRoot, path));
  } catch {
    return { refusal: "cited_section_not_found" };
  }
  const inside = relative(root, file);
  if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside))
    return { refusal: "cited_section_invalid" };
  if (!validPath(inside.split(sep).join("/"))) return { refusal: "cited_section_invalid" };
  try {
    const found = await stat(file);
    if (!found.isFile()) return { refusal: "cited_section_not_found" };
    if (found.size > CITED_DOCUMENT_MAXIMUM_BYTES) return { refusal: "cited_sections_too_large" };
  } catch {
    return { refusal: "cited_section_not_found" };
  }
  return { file };
}

/** Reads one cited section from the repository's working tree; a refusal when it is not there. */
export async function readCitedSection(
  repositoryRoot: string,
  cited: CitedSection,
): Promise<CitedSectionText | { refusal: CitedSectionRefusal }> {
  const document = await citedDocument(repositoryRoot, cited.path);
  if ("refusal" in document) return document;
  let content: string;
  try {
    content = await readFile(document.file, "utf8");
  } catch {
    return { refusal: "cited_section_not_found" };
  }
  const text = citedSectionText(content, cited.heading);
  if (text === null) return { refusal: "cited_section_not_found" };
  return { ...cited, text, contentHash: citedSectionHash(text) };
}

/** Reads every cited section, or the first refusal; the sections together stay within the bound. */
export async function readCitedSections(
  repositoryRoot: string,
  cited: readonly CitedSection[],
): Promise<
  | { status: "read"; sections: CitedSectionText[] }
  | { status: "refused"; reasonId: CitedSectionRefusal; section: CitedSection }
> {
  const sections: CitedSectionText[] = [];
  for (const entry of cited) {
    const read = await readCitedSection(repositoryRoot, entry);
    if ("refusal" in read) return { status: "refused", reasonId: read.refusal, section: entry };
    sections.push(read);
  }
  const bytes = sections.reduce((total, section) => total + Buffer.byteLength(section.text), 0);
  if (bytes > CITED_SECTIONS_MAXIMUM_BYTES)
    return { status: "refused", reasonId: "cited_sections_too_large", section: cited[0]! };
  return { status: "read", sections };
}

/**
 * What grounding restates as the rule: the owner's quoted sentences, then each section they adopt.
 * Both are untrusted data to the grounding session.
 */
export function citedSectionsGroundingRequest(
  ownerWords: string,
  sections: readonly CitedSectionText[],
): string {
  if (sections.length === 0) return ownerWords;
  return [
    ownerWords,
    "",
    "The owner's words above point to these canonical repository document sections. The rule is what the owner's words and these sections state together.",
    ...sections.flatMap((section) => ["", `[${section.path} — ${section.heading}]`, section.text]),
  ].join("\n");
}
