import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { execFile } from "@lervo/bounded-process";
import { sha256 } from "./integrity.js";
import {
  SettledAnswersUnreadError,
  settledFreshnessAnswers,
  type SettledFreshnessAnswer,
} from "./document-freshness-assessment-store.js";

const execute = promisify(execFile);

/**
 * The settled answers whose files the working tree still holds as they were. It rejects with
 * `SettledAnswersUnreadError` when the answers, or what Git says of the working tree, went unread.
 * Read-set checks affect reuse, never the retained canonical receipt or the owner's working tree.
 */
export async function workingFreshnessAnswers(root: string): Promise<SettledFreshnessAnswer[]> {
  const records = await settledFreshnessAnswers(root);
  return heldByWorkingTree(root, records).catch((error: unknown) => {
    throw new SettledAnswersUnreadError(error);
  });
}

async function heldByWorkingTree(
  root: string,
  records: readonly SettledFreshnessAnswer[],
): Promise<SettledFreshnessAnswer[]> {
  if (records.length === 0) return [];
  const result = await execute(
    "git",
    ["--no-optional-locks", "-C", root, "status", "--porcelain=v1", "-z", "--untracked-files=all"],
    {
      maxBuffer: 4 * 1024 * 1024,
      timeout: 60_000,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    },
  );
  const changed = new Set<string>();
  const entries = result.stdout.split("\0");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.length < 4) continue;
    changed.add(entry.slice(3));
    if (/^[RC]|^.[RC]/u.test(entry)) changed.add(entries[++i] ?? "");
  }
  const valid: SettledFreshnessAnswer[] = [];
  for (const record of records) {
    if (
      [
        ...record.assessment.dependency.objects,
        ...(record.assessment.dependency.references ?? []),
      ].some((object) =>
        [...changed].some((path) => path === object.path || path.startsWith(`${object.path}/`)),
      )
    )
      continue;
    let current = true;
    for (const evidence of record.assessment.dependency.evidence) {
      const bytes = await readFile(resolve(root, evidence.path)).catch(() => null);
      if (
        bytes === null
          ? !record.assessment.dependency.objects.some(
              (object) => object.path === evidence.path && object.objectName === null,
            )
          : sha256(bytes) !== evidence.hash
      ) {
        current = false;
        break;
      }
    }
    if (current) valid.push(record);
  }
  return valid;
}
