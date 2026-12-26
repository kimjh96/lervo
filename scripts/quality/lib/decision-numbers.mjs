// Which decision record a number belongs to (ADR-0999). Pure: Git stays with the caller.

const RECORD = /^docs\/decisions\/(?:.+\/)?(\d{4})-([^/]+)\.md$/u;
const HIGHEST_NUMBER = 9999;

/** The decision records among `paths`, each as its number and the title part of its file name. */
export function decisionRecords(paths) {
  return paths.flatMap((path) => {
    const match = RECORD.exec(path);
    return match === null ? [] : [{ number: match[1], slug: match[2], path }];
  });
}

/** The title part of a record's file name, as the records spell it: lowercase words and hyphens. */
export function recordSlug(title) {
  const slug = title
    .toLowerCase()
    .replaceAll(/['’`]/gu, "")
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");
  if (slug === "") throw new Error("The record's title has no letter or digit to name a file by.");
  return slug;
}

/** The first number above all of `numbers`. A gap is never filled: something may cite it. */
export function nextNumber(numbers) {
  const next = numbers.reduce((highest, number) => Math.max(highest, Number(number)), 0) + 1;
  if (next > HIGHEST_NUMBER)
    throw new Error(`Decision numbers have four digits, and ${HIGHEST_NUMBER} is taken.`);
  return String(next).padStart(4, "0");
}

/**
 * What to do with the number of one new `record`: `keep` it, `claim` it, or refuse it because
 * `holder` has it at `where`. `branch` is what the pushed branch holds, `earlier` every record its
 * base held or its commits added, `claimed` the name the number's claim carries, or null.
 */
export function judgeNumber({ record, branch, earlier, landed, published, claimed }) {
  // A record that moved, or changed its title on this branch, keeps the number it had.
  const own = new Set(
    [record, ...earlier]
      .filter((candidate) => candidate.number === record.number)
      .map((candidate) => candidate.slug),
  );
  const holderAmong = (records, names) =>
    records.find((other) => other.number === record.number && !names.has(other.slug))?.slug;
  const refuse = (holder, where) => ({ verdict: "refuse", holder, where });
  const twin = holderAmong(branch, new Set([record.slug]));
  if (twin !== undefined) return refuse(twin, "branch");
  const onDefault = holderAmong(landed, own);
  if (onDefault !== undefined) return refuse(onDefault, "default_branch");
  if (landed.some((other) => other.number === record.number)) return { verdict: "keep" };
  if (claimed !== null) return own.has(claimed) ? { verdict: "keep" } : refuse(claimed, "claim");
  const onPushed = holderAmong(published, own);
  return onPushed === undefined ? { verdict: "claim" } : refuse(onPushed, "pushed_branch");
}
