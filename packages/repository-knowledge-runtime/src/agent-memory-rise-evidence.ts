import { execFile } from "@lervo/bounded-process";

import type { StoredAgentMemory } from "./agent-memory-store.js";

/**
 * Whether lessons proposed to rise together are independent (ADR-0693 decision 8): from different
 * turns, and pointing at different events, so one event two agents saw never rises as a lesson.
 */
function fullCommit(root: string, sha: string): Promise<string> {
  return new Promise((resolveRun) => {
    execFile(
      "git",
      ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`],
      { cwd: root, timeout: 10_000 },
      (error, out) => resolveRun(error === null ? String(out).trim() : sha.toLowerCase()),
    );
  });
}

/**
 * What one piece of evidence points at: a commit by its full ID, a pull request by repository and
 * number, a plan item or a tag by name. A file is no event, so it never makes two lessons one.
 */
async function evidenceKeys(root: string, stored: StoredAgentMemory): Promise<string[]> {
  const keys: string[] = [];
  for (const evidence of stored.entry.source.evidence)
    if (evidence.kind === "commit") keys.push(`commit:${await fullCommit(root, evidence.sha)}`);
    else if (evidence.kind !== "file") keys.push(JSON.stringify(evidence).toLowerCase());
  return keys;
}

/**
 * Members from different turns and different evidence (ADR-0693 decision 8): no two share a
 * captured turn or, when recorded, a session, and no two point at the same event, so one event
 * never rises as a lesson.
 */
export async function independent(
  root: string,
  members: readonly StoredAgentMemory[],
): Promise<boolean> {
  const turns = members.map(
    (member) =>
      member.entry.source.workDigest ?? member.entry.source.sessionDigest ?? member.itemId,
  );
  const evidence = (await Promise.all(members.map((member) => evidenceKeys(root, member)))).flat();
  // A commit Git could not resolve keeps its short form, so a prefix of another key is the same.
  const same = (left: string, right: string) =>
    left === right ||
    (left.startsWith("commit:") &&
      right.startsWith("commit:") &&
      (left.startsWith(right) || right.startsWith(left)));
  const distinct = evidence.every((key, index) =>
    evidence.slice(index + 1).every((other) => !same(key, other)),
  );
  return new Set(turns).size === turns.length && distinct;
}
