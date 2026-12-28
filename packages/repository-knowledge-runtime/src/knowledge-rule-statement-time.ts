// When the owner stated each rule's present text (rule lifecycle, "The rule review"). The store's
// version says it for a rule stated into the store. The rules a migration imported share one
// version, which says only when they moved, so the repository's history of their former files gives
// the bounds. A rule neither tells about has no known time, and the review decides nothing by it.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { lervoRelativePaths } from "@lervo/project";
import {
  generatedRulePath,
  type KnowledgeRuleStatementTime,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";

import {
  MAXIMUM_PER_ITEM_RECORD_BYTES,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";
import { generatedRuleIdOf } from "./instruction-store-planning.js";

const run = promisify(execFile);
const STATE_ROOT = lervoRelativePaths.knowledgeState;
const STATE_FILE = "rule-file-times.json";
const SCHEMA_VERSION = 1;
const OUTPUT_BYTES = 64 * 1024 * 1024;
/** Starts each commit's time in the log, which no path can hold. */
const COMMIT_MARK = "\0";

/** The folder the rule files lived in before the store held them. */
function formerRuleFolder(ruleId: string): string {
  const path = generatedRulePath(ruleId);
  return path.slice(0, path.lastIndexOf("/"));
}

type FormerTimes = Map<string, KnowledgeRuleStatementTime>;

/** The commit up to which the history was read, and what it said of each former rule file. */
interface FormerTimesRecord {
  readonly head: string;
  readonly times: FormerTimes;
}

async function readRecord(root: string): Promise<FormerTimesRecord | null> {
  const value = (await readPrivate(
    root,
    STATE_ROOT,
    STATE_FILE,
    MAXIMUM_PER_ITEM_RECORD_BYTES,
  )) as {
    schemaVersion?: unknown;
    head?: unknown;
    times?: Record<string, KnowledgeRuleStatementTime>;
  } | null;
  if (
    value?.schemaVersion !== SCHEMA_VERSION ||
    typeof value.head !== "string" ||
    typeof value.times !== "object"
  )
    return null;
  return { head: value.head, times: new Map(Object.entries(value.times)) };
}

function widened(
  known: KnowledgeRuleStatementTime | undefined,
  at: string,
): KnowledgeRuleStatementTime {
  if (known === undefined) return { earliest: at, latest: at };
  return {
    earliest: Date.parse(at) < Date.parse(known.earliest) ? at : known.earliest,
    latest: Date.parse(at) > Date.parse(known.latest) ? at : known.latest,
  };
}

/**
 * The first and the last commit that wrote each former rule file. Only the commits since the last
 * reading are read, unless the checkout no longer stands on it. A history cut short by a shallow
 * clone would date a rule too late, so it tells nothing.
 */
async function formerFileTimes(root: string, ruleId: string): Promise<FormerTimes> {
  const git = async (...args: string[]) =>
    (await run("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: OUTPUT_BYTES })).stdout;
  if ((await git("rev-parse", "--is-shallow-repository")).trim() !== "false") return new Map();
  const head = (await git("rev-parse", "HEAD")).trim();
  const kept = await readRecord(root);
  if (kept?.head === head) return kept.times;
  // A kept commit this repository no longer has, or no longer builds on, has another history.
  const since =
    kept !== null &&
    (await git("merge-base", kept.head, head).then(
      (base) => base.trim() === kept.head,
      () => false,
    ))
      ? kept
      : null;
  const times: FormerTimes = new Map(since?.times);
  const log = await git(
    ...["log", "--no-show-signature", "--no-renames", "--diff-filter=AM", "--name-only"],
    "--format=%x00%cI",
    ...[since === null ? head : `${since.head}..${head}`, "--", formerRuleFolder(ruleId)],
  );
  for (const commit of log.split(COMMIT_MARK).slice(1)) {
    const [at = "", ...paths] = commit.split("\n").filter((line) => line !== "");
    for (const path of paths) {
      const written = generatedRuleIdOf(path);
      if (written !== undefined) times.set(written, widened(times.get(written), at));
    }
  }
  await writePrivate(
    root,
    STATE_ROOT,
    STATE_FILE,
    { schemaVersion: SCHEMA_VERSION, head, times: Object.fromEntries(times) },
    MAXIMUM_PER_ITEM_RECORD_BYTES,
  );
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
