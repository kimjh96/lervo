// The order of effects for a decision number (ADR-0999): taking one for a record that is not
// written yet, and checking the ones a push brings. `git` is `decisionNumberGit`'s port.
import { judgeNumber, nextNumber, recordSlug } from "./decision-numbers.mjs";

/** Takes the next free number for a record with `title`, or returns the one it already has. */
export async function takeNumber({ git, remote, defaultBranch, title }) {
  const slug = recordSlug(title);
  const landed = await git.recordsAt(defaultBranch);
  const landedNumbers = new Set(landed.map((record) => record.number));
  const claims = await git.claims(slug);
  // The default branch's own record ends a claim, so claims do not pile up.
  const ended = claims.filter((claim) => landedNumbers.has(claim.number));
  await git.release(ended.map((claim) => claim.number));
  const own = claims.find((claim) => claim.own && !landedNumbers.has(claim.number));
  if (own !== undefined) return { number: own.number, slug };
  const branches = ["--branches", `--remotes=${remote}`, "--not", defaultBranch];
  const unlanded = await git.recordsAddedIn(branches);
  const taken = [...landed, ...unlanded, ...claims].map((record) => record.number);
  for (;;) {
    const number = nextNumber(taken);
    if ((await git.claim(number, slug)) === slug) return { number, slug };
    taken.push(number);
  }
}

/**
 * The new records of `base..head` that cannot keep their number, each with who holds it and where.
 * A number nobody holds is claimed here, so of two pushes at once only one passes.
 */
export async function refusedNumbers({ git, remote, defaultBranch, base, head }) {
  const before = await git.recordsAt(base);
  const beforePaths = new Set(before.map((record) => record.path));
  const branch = await git.recordsAt(head);
  const added = branch.filter((record) => !beforePaths.has(record.path));
  if (added.length === 0) return [];
  const landed = await git.recordsAt(defaultBranch);
  const earlier = [...before, ...(await git.recordsAddedIn([`${base}..${head}`]))];
  const published = await git.recordsAddedIn([`--remotes=${remote}`, "--not", defaultBranch]);
  const refused = [];
  for (const record of added) {
    const judge = (claimed) => judgeNumber({ record, branch, earlier, landed, published, claimed });
    let judged = judge(await git.claimed(record.number));
    if (judged.verdict === "claim") judged = judge(await git.claim(record.number, record.slug));
    if (judged.verdict === "refuse") refused.push({ record, ...judged });
  }
  return refused;
}
