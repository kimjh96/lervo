// ADR-0919: a session start's answer is whole named sections within the provider's own limit. A
// provider shows the model only the first part of a longer answer, so what followed was lost with
// nobody told. A section is in the answer whole or left out by name, with the reason and the file
// that holds its text.

/** What a section is for, from what the answer keeps longest to what it gives up first. */
const KEPT_LONGEST_FIRST = [
  // Its delivery is already recorded, so it must be in the answer: it is chosen within
  // `startKnowledgeRoom`, which leaves the notice its place.
  "knowledge",
  // What the start could not bring, which nothing else says.
  "failures",
  // Names the epoch that later calls look for in the transcript.
  "epoch",
  "identity",
  "left_off",
  "plan",
  "work",
  // Comes with a later prompt when this start has no room for it.
  "new_instructions",
  "other_sessions",
  "repository",
  "team",
  "names",
  // The same at every start, and carried by the launch's session block where there is one.
  "guide",
] as const;

export type StartSectionKind = (typeof KEPT_LONGEST_FIRST)[number];

export interface StartSection {
  readonly kind: StartSectionKind;
  /** What the notice calls the section when it is left out. */
  readonly name: string;
  readonly text: string;
}

export interface FittedStart {
  readonly text: string;
  readonly omitted: readonly StartSection[];
}

const SEPARATOR = "\n\n";

/** The most characters the notice spends on names; beyond it, it counts the sections instead. */
const NOTICE_NAMES_CHARACTERS = 500;

/** The section to give up next: the last of the kind the answer gives up first. */
function nextToLeaveOut(kept: readonly StartSection[]): StartSection | undefined {
  return kept.reduce<StartSection | undefined>(
    (found, section) =>
      found === undefined ||
      KEPT_LONGEST_FIRST.indexOf(section.kind) >= KEPT_LONGEST_FIRST.indexOf(found.kind)
        ? section
        : found,
    undefined,
  );
}

function notice(omitted: readonly StartSection[], limit: number, where: string): string {
  const names = omitted.map((section) => section.name).join("; ");
  return noticeText(
    names.length <= NOTICE_NAMES_CHARACTERS ? names : `${omitted.length} sections`,
    limit,
    where,
  );
}

function noticeText(names: string, limit: number, where: string): string {
  return `Left out of this start, because the provider shows an answer whole only up to ${limit} characters: ${names}. ${where}`;
}

/**
 * The characters a start's knowledge may take so that it always fits beside the longest notice,
 * whichever of `wheres` that notice says.
 */
export function startKnowledgeRoom(limit: number, wheres: readonly string[]): number {
  const longest = Math.max(...wheres.map((where) => noticeText("", limit, where).length));
  return Math.max(0, limit - longest - NOTICE_NAMES_CHARACTERS - SEPARATOR.length);
}

/**
 * The sections in the order given, whole, within `limit` characters. When they do not fit, whole
 * sections are left out, first the kinds given up first, and a last line names them and says
 * `where` their text is.
 */
export function fitStartSections(
  sections: readonly StartSection[],
  limit: number,
  where: string,
): FittedStart {
  const kept = [...sections];
  const omitted: StartSection[] = [];
  for (;;) {
    const text = [
      ...kept.map((section) => section.text),
      ...(omitted.length === 0 ? [] : [notice(omitted, limit, where)]),
    ].join(SEPARATOR);
    const next = text.length <= limit ? undefined : nextToLeaveOut(kept);
    if (next === undefined) return { text, omitted };
    kept.splice(kept.indexOf(next), 1);
    omitted.unshift(next);
  }
}
