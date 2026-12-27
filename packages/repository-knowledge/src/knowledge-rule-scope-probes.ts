import { knowledgeGlobMatch } from "./knowledge-delivery-scope.js";

/**
 * Rule lifecycle, "Deriving scope": the texts a scope's proposal expects in governed work, and
 * where they occur outside that scope. The map shows names, and names do not show all the work an
 * area does, so both sessions could leave out an area that plainly does it (ADR-1010). The
 * proposal names literal texts, Lervo counts them in the files the scope leaves out, and the check
 * weighs what was found. A count never widens a scope by itself.
 */
const MAXIMUM_PROBES = 12;
const MINIMUM_PROBE_CHARACTERS = 4;
const MAXIMUM_PROBE_CHARACTERS = 80;
/** One line of text: the search matches within a line, and its argument holds no control character. */
const PROBE_TEXT = /^[^\u0000-\u001f\u007f]+$/u;
/** The files a hit names, those with the most matching lines first. */
const FILES_PER_HIT = 4;
/** The area of a tracked file at the repository's top level, which no area of the map holds. */
const TOP_LEVEL_AREA = "(top level)";

export const knowledgeRuleScopeProbesSchema = {
  type: "array",
  maxItems: MAXIMUM_PROBES,
  items: {
    type: "string",
    minLength: MINIMUM_PROBE_CHARACTERS,
    maxLength: MAXIMUM_PROBE_CHARACTERS,
  },
} as const;

export const KNOWLEDGE_RULE_SCOPE_PROBES_ASK = `File names cannot show all the work an area does. So also list in probes up to ${MAXIMUM_PROBES} literal texts, matched exactly and with letter case, that a file is likely to contain when it does work a clause of the rule governs, such as words the rule itself fixes or names the code would use. Prefer texts that rarely occur elsewhere, and give each clause that could govern work in several areas a probe. Each is one line of ${MINIMUM_PROBE_CHARACTERS} to ${MAXIMUM_PROBE_CHARACTERS} characters. They are searched in the files your paths leave out, and the check sees where they occur. List none for every_reply reach or actions.`;

export const KNOWLEDGE_RULE_SCOPE_PROBES_CHECK =
  "probeHits lists, for areas the scope leaves out, how many lines contain each text the proposing session expected in governed work, and some of the files, relative to the area. A hit is evidence to weigh, not proof: a text can occur for another reason. When the files named and the text show that an area does work a clause governs, that area is missed governed work, and missedPaths names it whole. An empty list for a scope of paths means the texts were searched and occur in no area it leaves out. null means the proposal named no text that could be searched, so what those areas contain is unknown, not absent.";

/** The files of one commit that contain a text, with how many of their lines do. */
export interface KnowledgeRuleScopeTextMatch {
  text: string;
  path: string;
  lines: number;
}

/** One text found in one area the scope leaves out; it names files and never quotes them. */
export interface KnowledgeRuleScopeProbeHit {
  area: string;
  text: string;
  lines: number;
  fileCount: number;
  files: string[];
}

const searchable = (probe: unknown): probe is string =>
  typeof probe === "string" &&
  probe.length >= MINIMUM_PROBE_CHARACTERS &&
  probe.length <= MAXIMUM_PROBE_CHARACTERS &&
  PROBE_TEXT.test(probe);

/**
 * The proposal's probes that can be searched, each once, the first of them up to the limit. A probe
 * is a search text and no part of the scope, so one outside the limits is left out and the scope is
 * still judged. An answer with no list of probes breaks the contract and is a `TypeError`.
 */
export function parseKnowledgeRuleScopeProbes(value: unknown): string[] {
  if (!Array.isArray(value)) throw new TypeError("invalid probes");
  return [...new Set(value.filter(searchable))].slice(0, MAXIMUM_PROBES);
}

/**
 * Where the probes occur outside the scope, by area and text. Markdown is left out: prose quotes a
 * rule's words without doing its work, and the map already names each specification by its title.
 */
export function knowledgeRuleScopeProbeHits(input: {
  matches: readonly KnowledgeRuleScopeTextMatch[];
  /** The globs of the proposed scope. */
  globs: readonly string[];
  areaPaths: readonly string[];
}): KnowledgeRuleScopeProbeHit[] {
  const narrowestFirst = [...input.areaPaths].sort((left, right) => right.length - left.length);
  const found = new Map<string, { area: string; text: string; files: [string, number][] }>();
  for (const { text, path, lines } of input.matches) {
    if (path.endsWith(".md")) continue;
    if (input.globs.some((glob) => knowledgeGlobMatch(glob, path) !== null)) continue;
    const area = narrowestFirst.find((prefix) => path.startsWith(prefix));
    const key = JSON.stringify([area ?? null, text]);
    const hit = found.get(key) ?? { area: area ?? TOP_LEVEL_AREA, text, files: [] };
    hit.files.push([area === undefined ? path : path.slice(area.length), lines]);
    found.set(key, hit);
  }
  const order = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
  return [...found.values()]
    .map(({ area, text, files }) => ({
      area,
      text,
      lines: files.reduce((total, [, lines]) => total + lines, 0),
      fileCount: files.length,
      files: files
        .sort((left, right) => right[1] - left[1] || order(left[0], right[0]))
        .slice(0, FILES_PER_HIT)
        .map(([path]) => path),
    }))
    .sort((left, right) => order(left.area, right.area) || order(left.text, right.text));
}
