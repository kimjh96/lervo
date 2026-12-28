// When the owner stated each rule's present text (rule lifecycle, "The rule review"). The store's
// version says it for a rule stated into the store. The rules a migration imported share one
// version, which says only when they moved, so the repository's history of their former files gives
// the bounds. A rule neither tells about has no known time, and the review decides nothing by it.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  generatedRulePath,
  type KnowledgeRuleStatementTime,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";

import { generatedRuleIdOf } from "./instruction-store-planning.js";

const run = promisify(execFile);
const OUTPUT_BYTES = 64 * 1024 * 1024;
/** Starts each commit's time in the log, which no path can hold. */
const COMMIT_MARK = "\0";

/** The folder the rule files lived in before the store held them. */
function formerRuleFolder(ruleId: string): string {
  const path = generatedRulePath(ruleId);
  return path.slice(0, path.lastIndexOf("/"));
}

/**
 * The first and the last commit that wrote each former rule file. A history cut short by a shallow
 * clone would date a rule too late, so it tells nothing.
 */
async function formerFileTimes(
  root: string,
  ruleId: string,
): Promise<Map<string, KnowledgeRuleStatementTime>> {
  const git = async (...args: string[]) =>
    (await run("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: OUTPUT_BYTES })).stdout;
  const times = new Map<string, KnowledgeRuleStatementTime>();
  if ((await git("rev-parse", "--is-shallow-repository")).trim() !== "false") return times;
  const log = await git(
    ...["log", "--no-renames", "--diff-filter=AM", "--name-only", "--format=%x00%cI", "HEAD"],
    ...["--", formerRuleFolder(ruleId)],
  );
  for (const commit of log.split(COMMIT_MARK).slice(1)) {
    const [at = "", ...paths] = commit.split("\n").filter((line) => line !== "");
    for (const path of paths) {
      const written = generatedRuleIdOf(path);
      if (written === undefined) continue;
      const known = times.get(written);
      times.set(written, {
        earliest:
          known === undefined || Date.parse(at) < Date.parse(known.earliest) ? at : known.earliest,
        latest:
          known === undefined || Date.parse(at) > Date.parse(known.latest) ? at : known.latest,
      });
    }
  }
  return times;
}

/** The time of each rule's present text, or null when neither the store nor Git tells it. */
export async function knowledgeRuleStatementTimes(
  root: string,
  ledger: Pick<KnowledgeStoreLedger, "history" | "versions">,
  ruleIds: readonly string[],
): Promise<Map<string, KnowledgeRuleStatementTime | null>> {
  const versions = new Map(ledger.versions.map((entry) => [entry.version, entry]));
  const times = new Map<string, KnowledgeRuleStatementTime | null>();
  const entered: string[] = [];
  for (const ruleId of ruleIds) {
    const history = ledger.history.get(ruleId) ?? [];
    const version = versions.get(history.at(-1)?.version ?? 0);
    const texts = (version?.itemChanges ?? []).filter(
      (change) => change.kind === "owner_rule" && change.contentHash !== null,
    );
    const at = version?.publishedAt;
    // One statement writes one rule's text, so a version with several is an import.
    times.set(ruleId, at === undefined || texts.length !== 1 ? null : { earliest: at, latest: at });
    // The first text the store had of a rule may have been a file before.
    if (history.length === 1 || texts.length !== 1) entered.push(ruleId);
  }
  const [first] = entered;
  if (first === undefined) return times;
  const former = await formerFileTimes(root, first);
  for (const ruleId of entered) {
    const written = former.get(ruleId);
    if (written !== undefined) times.set(ruleId, written);
  }
  return times;
}
