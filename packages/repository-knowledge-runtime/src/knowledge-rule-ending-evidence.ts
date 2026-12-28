// What the project shows about something an owner rule asked for that ends (rule lifecycle, "The
// rule review"): the commits since the statement that name it, the files that held it then and hold
// it now, the work closed about it since, and today's date. The ending check judges these; this
// module only collects them, bounded, and says when there is nothing new to judge.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  canonicalJson,
  sha256,
  type KnowledgeRuleEndingCandidate,
  type KnowledgeRuleEndingFact,
  type KnowledgeRuleStatementTime,
  type WorkLedger,
} from "@lervo/repository-knowledge";

import {
  knowledgeRuleScopeTextSearchAt,
  type KnowledgeRuleScopeTextSearch,
} from "./knowledge-rule-scope-text-search.js";
import { workClosedSince } from "./turn-promise-open-work.js";

const run = promisify(execFile);
const OUTPUT_BYTES = 16 * 1024 * 1024;
/** The commits read per probe; only the first and the last few of them become facts. */
const COMMITS_READ = 400;
/** The oldest and the newest commits kept per probe: the change itself, and how it stands since. */
const COMMITS_KEPT_AT_EACH_END = 2;
const WORK_KEPT = 3;
const EXAMPLE_FILES = 5;
const MAXIMUM_SUBJECT_CHARACTERS = 200;
const DATE_CHARACTERS = "YYYY-MM-DD".length;

/** What the evidence is read from: one checkout at one commit, and its closed work. */
export interface KnowledgeRuleEndingSource {
  root: string;
  head: string;
  /** Null for a repository that keeps no work records. */
  work: Pick<WorkLedger, "records" | "changedAt"> | null;
  now: Date;
}

export interface KnowledgeRuleEndingEvidence {
  facts: KnowledgeRuleEndingFact[];
  /** Whether the date the rule itself names has passed. */
  deadlinePassed: boolean;
  /**
   * What an answer depends on. It leaves the date out, since a day passing shows nothing by itself,
   * and holds whether the rule's own date passed, which does.
   */
  digest: string;
}

/** The day an ISO time falls on, in UTC. */
export function isoDay(at: string): string {
  return new Date(at).toISOString().slice(0, DATE_CHARACTERS);
}

async function git(root: string, args: readonly string[]): Promise<string> {
  const { stdout } = await run("git", ["-C", root, ...args], {
    encoding: "utf8",
    maxBuffer: OUTPUT_BYTES,
  });
  return stdout;
}

/** The first and the last entries of a list, each once, in its order. */
function bothEnds<T>(list: readonly T[], each: number): T[] {
  return list.length <= each * 2 ? [...list] : [...list.slice(0, each), ...list.slice(-each)];
}

type Unnumbered = KnowledgeRuleEndingFact extends infer Fact
  ? Fact extends { id: string }
    ? Omit<Fact, "id">
    : never
  : never;

async function commitFacts(
  source: KnowledgeRuleEndingSource,
  probe: string,
  since: string,
): Promise<Unnumbered[]> {
  const log = await git(source.root, [
    ...["log", "--no-color", "--fixed-strings", `--grep=${probe}`, `--since=${since}`],
    ...[`--max-count=${COMMITS_READ}`, "--format=%cI%x09%s", source.head],
  ]);
  const commits = log.split("\n").filter((line) => line !== "");
  return bothEnds(commits, COMMITS_KEPT_AT_EACH_END).map((line) => {
    const tab = line.indexOf("\t");
    return {
      kind: "commit",
      probe,
      on: isoDay(line.slice(0, tab)),
      subject: line.slice(tab + 1).slice(0, MAXIMUM_SUBJECT_CHARACTERS),
    };
  });
}

async function filesFact(
  probe: string,
  before: KnowledgeRuleScopeTextSearch,
  now: KnowledgeRuleScopeTextSearch,
): Promise<Unnumbered[]> {
  const [then, held] = [await before([probe]), await now([probe])];
  if (then.length === 0 && held.length === 0) return [];
  return [
    {
      kind: "files",
      probe,
      filesBefore: then.length,
      filesNow: held.length,
      examplesNow: held.slice(0, EXAMPLE_FILES).map((match) => match.path),
    },
  ];
}

function workFacts(source: KnowledgeRuleEndingSource, probe: string, since: string): Unnumbered[] {
  if (source.work === null) return [];
  const sought = probe.toLowerCase();
  return workClosedSince(
    source.work,
    (record) =>
      record.state === "done" &&
      `${record.title}\n${record.doneWhen ?? ""}`.toLowerCase().includes(sought),
    since,
  )
    .sort((left, right) => Date.parse(right.closedAt) - Date.parse(left.closedAt))
    .slice(0, WORK_KEPT)
    .map((record) => ({
      kind: "work",
      probe,
      on: isoDay(record.closedAt),
      title: record.title,
      doneWhen: record.doneWhen ?? "",
    }));
}

/**
 * Reads the evidence of endings from one checkout. A failed read rejects: evidence that could not
 * be read is never the same as none.
 */
export function knowledgeRuleEndingEvidenceReader(
  source: KnowledgeRuleEndingSource,
): (
  candidate: KnowledgeRuleEndingCandidate,
  statedAt: KnowledgeRuleStatementTime,
) => Promise<KnowledgeRuleEndingEvidence> {
  const searches = new Map<string, KnowledgeRuleScopeTextSearch>();
  const searchAt = (commit: string) => {
    const search = searches.get(commit) ?? knowledgeRuleScopeTextSearchAt(source.root, commit);
    searches.set(commit, search);
    return search;
  };
  return async (candidate, statedAt) => {
    const found: Unnumbered[] = [];
    const before = (
      await git(source.root, [
        ...["rev-list", "--max-count=1", `--before=${statedAt.earliest}`, source.head],
      ])
    ).trim();
    for (const probe of candidate.probes) {
      found.push(...(await commitFacts(source, probe, statedAt.latest)));
      // Without a commit from before the statement, how many files held it then is not known.
      if (before !== "")
        found.push(...(await filesFact(probe, searchAt(before), searchAt(source.head))));
      found.push(...workFacts(source, probe, statedAt.latest));
    }
    const today = isoDay(source.now.toISOString());
    const deadlinePassed = candidate.endsOn !== null && today > candidate.endsOn;
    const numbered = [
      { kind: "date" as const, today, statedOn: isoDay(statedAt.latest) },
      ...found,
    ].map((fact, at) => ({ id: `fact_${at + 1}`, ...fact }) as KnowledgeRuleEndingFact);
    return {
      facts: numbered,
      deadlinePassed,
      digest: sha256(canonicalJson({ found, deadlinePassed })),
    };
  };
}
