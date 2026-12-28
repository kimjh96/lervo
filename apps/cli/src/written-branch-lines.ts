// ADR-1020: where a told break's line stands once the checkout has moved off its commit. The tip of
// the branch its commit was made on says it, read from Git without a checkout.
import type { WrittenBreak, WrittenLinePresence } from "@lervo/repository-knowledge-runtime";

import { turnGit } from "./terminal-turn-git.js";
import { linesHolding, writtenLinesNow, type WrittenLinesLook } from "./written-checkout.js";

/** How long Git may take to read the files of the branches the checkout is not on. */
const BRANCH_READ_MS = 400;
/** The header `git cat-file --batch` writes before an object it has. */
const OBJECT_HEADER = /^[a-f0-9]+ [a-z]+ (\d+)$/u;

type Look = typeof writtenLinesNow;

/** How told breaks stand, each in the checkout or on the revision that speaks for it. */
export interface ToldLinesLook extends WrittenLinesLook {
  /** The file's text on that revision; null for one the checkout itself answers, or nothing does. */
  revisionText(item: WrittenBreak): string | null;
}

const branchOf = ({ branch }: WrittenBreak) => (branch === null ? [] : [`refs/heads/${branch}`]);

/**
 * The revisions that may answer for an answer under review. Whether the text as it was written breaks
 * its rule can be read from its own commit when no branch is left; whether it was corrected cannot.
 */
const reviewedAt = (item: WrittenBreak) => [
  ...branchOf(item),
  ...(item.answer?.kind === "not_a_break" ? [item.commit] : []),
];

/** The objects `names` stand for, null for one Git does not have; null when Git does not answer. */
async function objectsOf(
  root: string,
  names: string[],
): Promise<Map<string, string | null> | null> {
  // Latin-1 keeps one character for each byte, which is what the headers count.
  const output = await turnGit(root, ["cat-file", "--batch"], performance.now() + BRANCH_READ_MS, {
    input: `${names.join("\n")}\n`,
    encoding: "latin1",
  }).catch(() => null);
  if (output === null) return null;
  const objects = new Map<string, string | null>();
  let at = 0;
  for (const name of names) {
    const end = output.indexOf("\n", at);
    if (end < 0) return null;
    const size = OBJECT_HEADER.exec(output.slice(at, end))?.[1];
    at = end + 1;
    if (size === undefined) objects.set(name, null);
    else {
      const bytes = output.slice(at, at + Number(size));
      objects.set(name, Buffer.from(bytes, "latin1").toString("utf8"));
      at += Number(size) + 1;
    }
  }
  return objects;
}

/** The file of each item on the first of its `revisions` that Git has; null text for no such file. */
async function textsOnRevisions(
  root: string,
  items: readonly WrittenBreak[],
  revisions: (item: WrittenBreak) => string[],
): Promise<Map<string, string | null>> {
  const texts = new Map<string, string | null>();
  // A line of Git's input is one name, so a path that holds a line break cannot be asked for.
  const asked = items.filter(({ path }) => !path.includes("\n"));
  const commitName = (revision: string) => `${revision}^{commit}`;
  const names = asked.flatMap((item) =>
    revisions(item).flatMap((revision) => [commitName(revision), `${revision}:${item.path}`]),
  );
  if (names.length === 0) return texts;
  const objects = await objectsOf(root, [...new Set(names)]);
  for (const item of asked) {
    const revision = revisions(item).find((name) => objects?.get(commitName(name)) != null);
    if (revision !== undefined)
      texts.set(item.id, objects?.get(`${revision}:${item.path}`) ?? null);
  }
  return texts;
}

async function linesAt(
  revisions: (item: WrittenBreak) => string[],
  ...[root, items, known]: Parameters<Look>
): Promise<ToldLinesLook> {
  const look = await writtenLinesNow(root, items, known);
  const away = items.filter((item) => look.presence(item) === "not_looked");
  const texts = await textsOnRevisions(root, away, revisions);
  const presence = (item: WrittenBreak): WrittenLinePresence => {
    const text = texts.get(item.id);
    if (text === undefined) return look.presence(item);
    return text?.includes(item.quote) === true ? "present" : "gone";
  };
  const revisionText = ({ id }: WrittenBreak) => texts.get(id) ?? null;
  const lines = (item: WrittenBreak) => {
    const text = revisionText(item);
    return text === null ? look.lines(item) : linesHolding(text, item.quote);
  };
  return { said: look.said, presence, lines, revisionText };
}

/**
 * Whether the line of each told break stands now: in the checkout where it stands on the commit, else
 * on the tip of the commit's branch. It is `not_looked` where that branch is gone, or Git does not say.
 */
export const toldLinesNow = (...look: Parameters<Look>): Promise<ToldLinesLook> =>
  linesAt(branchOf, ...look);

/** The same for answers under review, which a commit left on no branch can still show. */
export const reviewedLinesNow = (...look: Parameters<Look>): Promise<ToldLinesLook> =>
  linesAt(reviewedAt, ...look);
