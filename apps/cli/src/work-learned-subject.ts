// The subject a lesson joins or starts (ADR-0726 decision 4). A subject the agent names is joined;
// paths alone only name a new one, and are refused with the lesson they meet, so a lesson never
// replaces another the agent did not choose to replace (pli_c7f6360a).
import { agentMemoryPathsSubject } from "@lervo/repository-knowledge";
import type { StoredAgentMemory } from "@lervo/repository-knowledge-runtime";

/** The words of a lesson or subject, without commit hashes and bare numbers. */
export function lessonWords(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter(
    (word) => !/^[0-9a-f]{7,40}$/u.test(word) && !/^\d+$/u.test(word),
  );
}

/**
 * Whether a lesson's path holds `path`. A glob matches any text from its first `*`; a plain path
 * holds only itself and what lies under it as a directory, so `packages/repository-knowledge`, as
 * an entry kept before directories ended in `/`, never holds `packages/repository-knowledge-runtime`.
 */
function overlaps(entryPath: string, path: string): boolean {
  const glob = entryPath.indexOf("*");
  if (glob !== -1) return glob > 0 && path.startsWith(entryPath.slice(0, glob));
  return (
    entryPath === path || path.startsWith(entryPath.endsWith("/") ? entryPath : `${entryPath}/`)
  );
}

export type LearnedSubject =
  | {
      readonly subject: string;
      readonly joins: StoredAgentMemory | null;
      /** Set when Lervo named the subject from the lesson's paths. */
      readonly fromPaths?: true;
    }
  | {
      readonly refusal: string;
      /** The lesson the paths met, whose text the refusal shows. */
      readonly lesson?: StoredAgentMemory;
    };

/**
 * The subject a lesson joins or starts. A subject the agent names is joined; paths alone only name a
 * new one, and are refused with the lesson they meet (pli_c7f6360a).
 */
export function chooseLearnedSubject(input: {
  readonly paths: readonly string[];
  readonly entries: readonly StoredAgentMemory[];
  readonly subject?: string;
  readonly newSubject?: string;
  /** Every lesson of the agent's own, resting ones too, which `subject` may name (Bora, #1276). */
  readonly named?: readonly StoredAgentMemory[];
}): LearnedSubject {
  const bySubject = (subject: string) =>
    input.entries.find((stored) => stored.entry.subject === subject) ?? null;
  if (input.newSubject !== undefined)
    return { subject: input.newSubject, joins: bySubject(input.newSubject) };
  if (input.subject !== undefined) {
    const joins = bySubject(input.subject);
    if (joins !== null) return { subject: input.subject, joins };
    // A lesson of the agent's that rests is still its own: naming it is not a miss.
    if ((input.named ?? []).some((stored) => stored.entry.subject === input.subject))
      return { subject: input.subject, joins: null };
    const near = input.entries
      .map((stored) => stored.entry.subject)
      .filter((subject) =>
        lessonWords(subject).some((word) => lessonWords(input.subject!).includes(word)),
      );
    return {
      refusal: `you have no lesson on "${input.subject}"${near.length === 0 ? "" : `; near: ${near.join(", ")}`}. Name one of yours, or start one with --learned-new-subject.`,
    };
  }
  if (input.paths.length === 0)
    return {
      refusal:
        "it names no path and no subject. Add --learned-path, --learned-subject for one of your lessons, or --learned-new-subject.",
    };
  // Paths alone never replace a lesson: they only start one. The store keeps one item per agent and
  // subject, and a lesson that joins another by its files replaces its whole text. Joining by the
  // most overlapping paths, the seen check passed whenever a hook had delivered the old text, so on
  // 2026-12-09 the #1501 release-order lesson replaced two other lessons on the same work-records
  // files that the agent never chose to replace (pli_c7f6360a). Files say where a lesson is
  // delivered, not that it is the same lesson (pli_16fa3fdf), and a subject's shape says nothing of
  // who named it (#1381). A lesson Lervo named from paths that the paths meet is the one they would
  // have joined: it is refused with its text, so the agent names it or names a new topic. A topic the
  // agent named is met only by its subject, since its globs often cover a whole package.
  const meets = input.entries
    .filter((stored) => stored.entry.subjectFrom === "paths")
    .map((stored) => ({
      stored,
      shared: input.paths.filter((path) =>
        filesOf(stored).some((entryPath) => overlaps(entryPath, path)),
      ),
    }))
    .filter(({ shared }) => shared.length > 0)
    .sort((left, right) => right.shared.length - left.shared.length);
  if (meets[0] !== undefined)
    return pathsMeetLesson(meets[0].stored, `is on the same files (${listed(meets[0].shared)})`);
  const subject = agentMemoryPathsSubject(input.paths);
  if (subject === null)
    return {
      refusal:
        "its paths name no subject: a file at the repository root or under a directory such as .changes names none. Give --learned-new-subject <name>, or --learned-subject for one of your lessons.",
    };
  // A resting lesson is the same item, so the subject the paths name is refused while any lesson of
  // the agent's holds it: a topic it named, or Lervo's lesson on other files of that directory, as a
  // lesson on terminal-context-serve.ts replaced memory_3c6f91c1 on work-room*.ts (pli_c82764ba).
  const named = [...(input.named ?? []), ...input.entries].find(
    (stored) => stored.entry.subject === subject,
  );
  if (named !== undefined)
    return pathsMeetLesson(
      named,
      named.entry.subjectFrom !== "paths"
        ? "is a topic you named"
        : named.entry.scope.paths.some((entryPath) =>
              input.paths.some((path) => overlaps(entryPath, path) || overlaps(path, entryPath)),
            )
          ? `is on the same files (${listed(named.entry.scope.paths)})`
          : `is on other files (${listed(named.entry.scope.paths)})`,
    );
  return { subject, joins: null, fromPaths: true };
}

/**
 * The paths that say what a lesson Lervo named from paths is on: its files and globs, and the
 * directories its subject holds. A change larger than an entry's paths keeps each file's directory
 * (lessonPaths), and a lesson whose files share no directory is named from the first, so a directory
 * outside the subject says only where the lesson is delivered. Read as its files, apps/cli/src/ made
 * a lesson on a conversation view meet every later lesson on the CLI (pli_34cf6939).
 */
function filesOf(stored: StoredAgentMemory): string[] {
  const subject = `${stored.entry.subject}/`;
  return stored.entry.scope.paths.filter(
    (path) => !path.endsWith("/") || path === subject || path.startsWith(subject),
  );
}

function listed(paths: readonly string[]): string {
  return paths.slice(0, 3).join(", ") || "no path";
}

/**
 * Why paths alone do not replace `lesson`, with the two commands that name a subject. The caller
 * shows the lesson's text, so a `--learned-subject` write that follows starts from it.
 */
function pathsMeetLesson(lesson: StoredAgentMemory, why: string): LearnedSubject {
  const { subject } = lesson.entry;
  return {
    refusal: `your lesson "${subject}" ${why}, so a lesson by its paths alone does not replace it. Give --learned-subject ${subject} to write that lesson's whole new text, which then must say all of it, or --learned-new-subject <name> for a topic of its own.`,
    lesson,
  };
}
