// ADR-1020: where a told break's line stands once the checkout has moved off its commit. The tip of
// the branch its commit was made on says it, read from Git without a checkout.
import type { OwnerRuleWrittenLineHistory } from "@lervo/repository-knowledge";
import type {
  OutsideHead,
  WrittenBreak,
  WrittenLinePresence,
} from "@lervo/repository-knowledge-runtime";

import { turnGit, unlessGitFails } from "./terminal-turn-git.js";
import { TERMINAL_HOOK_LIMITS } from "./terminal-hook-limits.js";
import { linesTakenOut, type MissingLine } from "./written-branch-removal.js";
import {
  checkoutReading,
  linesHolding,
  REMOVED_CHECKOUT_LOOK,
  writtenLinesNow,
  type WrittenCheckout,
  type WrittenLinesLook,
} from "./written-checkout.js";
import { lineHistoryAt } from "./written-correction-commit.js";

/** The header `git cat-file --batch` writes before an object it has. */
const OBJECT_HEADER = /^([a-f0-9]+) [a-z]+ (\d+)$/u;

type LookArguments = [
  checkout: WrittenCheckout,
  items: readonly WrittenBreak[],
  known?: OutsideHead,
];

/** The same for answers under review. */
export interface ReviewedLinesLook extends ToldLinesLook {
  /** The file as the break's own commit wrote it; null when Git does not give it. */
  writtenText(item: WrittenBreak): string | null;
  /** Whether the line ever stood in the history of the commit the answer names. */
  lineHistory(item: WrittenBreak): OwnerRuleWrittenLineHistory;
}

/** How told breaks stand, each in the checkout or on the revision that speaks for it. */
export interface ToldLinesLook extends WrittenLinesLook {
  /** Where the checkout's files are read: the main checkout's root for one that was removed. */
  readonly root: string;
  readonly removed: boolean;
  /** The file's text on that revision; null for one the checkout itself answers, or nothing does. */
  revisionText(item: WrittenBreak): string | null;
}

const tipOf = (branch: string | null) => (branch === null ? [] : [`refs/heads/${branch}`]);
const branchOf = ({ branch }: WrittenBreak) => tipOf(branch);

/**
 * The revisions that may answer for an answer under review. Whether the text as it was written breaks
 * its rule can be read from its own commit when no branch is left; whether it was corrected cannot.
 */
const reviewedAt = (item: WrittenBreak) => [
  ...branchOf(item),
  ...(item.answer?.kind === "not_a_break" ? [item.commit] : []),
];

interface GitObject {
  readonly id: string;
  readonly text: string;
}

/** The objects `names` stand for, without those Git does not have; null when Git does not answer. */
async function objectsOf(
  root: string,
  names: string[],
  deadlineAt: number,
): Promise<Map<string, GitObject> | null> {
  // Latin-1 keeps one character for each byte, which is what the headers count.
  const input = `${names.join("\n")}\n`;
  const output = await unlessGitFails(
    turnGit(root, ["cat-file", "--batch"], deadlineAt, { input, encoding: "latin1" }),
  );
  if (output === null) return null;
  const objects = new Map<string, GitObject>();
  let at = 0;
  for (const name of names) {
    const end = output.indexOf("\n", at);
    if (end < 0) return null;
    const header: (string | undefined)[] = OBJECT_HEADER.exec(output.slice(at, end)) ?? [];
    const [, id, size] = header;
    at = end + 1;
    if (id === undefined) continue;
    const bytesEnd = at + Number(size);
    // An output that stops inside an object is not that object.
    if (output[bytesEnd] !== "\n") return null;
    const text = Buffer.from(output.slice(at, bytesEnd), "latin1").toString("utf8");
    objects.set(name, { id, text });
    at = bytesEnd + 1;
  }
  return objects;
}

/** A break's file on the tip of its branch, whose text does not show the line. */
interface MissingOn extends MissingLine {
  readonly item: WrittenBreak;
  readonly text: string | null;
}

/** What a revision says of a break: its file's text there, and whether that still shows the line. */
interface Said {
  readonly presence: "present" | "gone";
  readonly text: string | null;
}

/** What the first of each item's `revisions` that can say it says of its line. */
async function saidOnRevisions(
  root: string,
  items: readonly WrittenBreak[],
  revisions: (item: WrittenBreak) => string[],
): Promise<Map<string, Said>> {
  const said = new Map<string, Said>();
  // A line of Git's input is one name, so a path that holds a line break cannot be asked for.
  const asked = items.filter(({ path }) => !path.includes("\n"));
  const commitName = (revision: string) => `${revision}^{commit}`;
  const names = asked.flatMap((item) =>
    revisions(item).flatMap((revision) => [commitName(revision), `${revision}:${item.path}`]),
  );
  if (names.length === 0) return said;
  const deadlineAt = performance.now() + TERMINAL_HOOK_LIMITS.writtenBranchGit;
  const objects = await objectsOf(root, [...new Set(names)], deadlineAt);
  const missing: MissingOn[] = [];
  for (const item of asked)
    for (const revision of revisions(item)) {
      const tip = objects?.get(commitName(revision))?.id;
      if (tip === undefined) continue;
      const file = objects?.get(`${revision}:${item.path}`);
      const text = file?.text ?? null;
      if (text?.includes(item.quote) === true) {
        said.set(item.id, { presence: "present", text });
        break;
      }
      const { commit, path } = item;
      if (revision !== commit)
        missing.push({ item, commit, path, ref: revision, tip, object: file?.id ?? null, text });
    }
  if (missing.length === 0) return said;
  const taken = await linesTakenOut(root, missing, deadlineAt);
  // The branch comes before the commit itself, so a line taken out there is gone.
  for (const line of taken) said.set(line.item.id, { presence: "gone", text: line.text });
  return said;
}

async function linesAt(
  revisions: (item: WrittenBreak) => string[],
  ...[checkout, items, known]: LookArguments
): Promise<ToldLinesLook> {
  const { root, removed } = await checkoutReading(checkout);
  const look = removed ? REMOVED_CHECKOUT_LOOK : await writtenLinesNow(root, items, known);
  const away = items.filter((item) => look.presence(item) === "not_looked");
  // The files of the checked-out branch speak for it; its tip still shows a line only they took out.
  const checkedOut = tipOf(look.branch);
  const said = await saidOnRevisions(root, away, (item) =>
    revisions(item).filter((revision) => !checkedOut.includes(revision)),
  );
  const presence = (item: WrittenBreak): WrittenLinePresence =>
    said.get(item.id)?.presence ?? look.presence(item);
  const revisionText = ({ id }: WrittenBreak) => said.get(id)?.text ?? null;
  const lines = (item: WrittenBreak) => {
    const text = revisionText(item);
    return text === null ? look.lines(item) : linesHolding(text, item.quote);
  };
  return { ...look, root, removed, presence, lines, revisionText };
}

/**
 * Whether the line of each told break stands now: in the checkout where it stands on the commit, else
 * on the tip of the commit's branch, unless that is checked out. It is `not_looked` where that branch is gone or was moved off the
 * commit, or Git does not say.
 */
export const toldLinesNow = (...look: LookArguments): Promise<ToldLinesLook> =>
  linesAt(branchOf, ...look);

/** Each item's file in the commit `commitOf` names for it; one Git did not read is left out. */
async function textsIn(
  root: string,
  items: readonly WrittenBreak[],
  commitOf: (item: WrittenBreak) => string | undefined,
): Promise<Map<string, string>> {
  const asked = items.flatMap((item) => {
    const { id, path } = item;
    const commit = commitOf(item);
    return commit === undefined || path.includes("\n")
      ? []
      : [{ id, commit, file: `${commit}:${path}` }];
  });
  if (asked.length === 0) return new Map();
  const names = [...new Set(asked.flatMap(({ commit, file }) => [commit, file]))];
  const objects = await objectsOf(
    root,
    names,
    performance.now() + TERMINAL_HOOK_LIMITS.writtenBranchGit,
  );
  return new Map(
    asked.flatMap(({ id, commit, file }) =>
      objects?.has(commit) === true ? [[id, objects.get(file)?.text ?? ""] as const] : [],
    ),
  );
}

/**
 * The same for answers under review, which a commit left on no branch can still show. An answer that
 * names the commit of its correction is read there and nowhere else (ADR-1123). Its place counts as
 * present whatever that file holds, empty for one the commit does not have: a commit that never had
 * the line lacks it too, so only the review tells whether it was corrected.
 */
export async function reviewedLinesNow(
  ...[checkout, items, known]: LookArguments
): Promise<ReviewedLinesLook> {
  const { root } = await checkoutReading(checkout);
  const names = ({ answer }: WrittenBreak) => answer?.correctedIn !== undefined;
  const histories = Promise.all(
    items.flatMap((item) => {
      const commit = item.answer?.correctedIn;
      return commit === undefined
        ? []
        : [lineHistoryAt(root, item, commit).then((history) => [item.id, history] as const)];
    }),
  );
  const [look, texts, written, history] = await Promise.all([
    linesAt(
      reviewedAt,
      checkout,
      items.filter((item) => !names(item)),
      known,
    ),
    textsIn(root, items, ({ answer }) => answer?.correctedIn),
    textsIn(root, items, ({ commit }) => commit),
    histories.then((said) => new Map(said)),
  ]);
  return {
    ...look,
    presence: (item) => {
      if (!names(item)) return look.presence(item);
      return texts.has(item.id) ? "present" : "not_looked";
    },
    revisionText: (item) => texts.get(item.id) ?? look.revisionText(item),
    writtenText: ({ id }) => written.get(id) ?? null,
    lineHistory: ({ id }) => history.get(id) ?? "unknown",
  };
}
