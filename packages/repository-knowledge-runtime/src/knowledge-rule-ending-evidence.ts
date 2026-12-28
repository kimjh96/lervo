// What the project shows about something an owner rule asked for that ends (rule lifecycle, "The
// rule review"): the commits and the closed work since the statement that come closest to its words,
// the files that held its strings then and hold them now, and today's date. The ending check judges
// these; this module only collects them, bounded, and says when there is nothing new to judge.
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

import {
  canonicalJson,
  sha256,
  textRelevance,
  type KnowledgeRuleEndingCandidate,
  type KnowledgeRuleEndingFact,
  type KnowledgeRuleStatementTime,
  type TextRelevanceKept,
  type WorkLedger,
} from "@lervo/repository-knowledge";

import {
  knowledgeRuleScopeTextSearchAt,
  type KnowledgeRuleScopeTextSearch,
} from "./knowledge-rule-scope-text-search.js";
import { workClosedSince } from "./turn-promise-open-work.js";

const run = promisify(execFile);
const OUTPUT_BYTES = 16 * 1024 * 1024;
const COMMITS_KEPT = 10;
const WORK_KEPT = 4;
/**
 * How long before a rule was written down its change may have been made. The owner speaks first, so
 * work on the request can be committed before the rule about it is.
 */
const WRITTEN_DOWN_WITHIN = 24 * 60 * 60 * 1000;
const EXAMPLE_FILES = 5;
const MAXIMUM_SUBJECT_CHARACTERS = 200;
const MAXIMUM_DETAIL_CHARACTERS = 600;
/**
 * One commit per NUL-ended record: its hash, its time, and its whole message. A repository set to
 * show signatures would have Git print what it found of each before the record.
 */
const COMMIT_RECORDS = [
  "--no-color",
  "--no-show-signature",
  "-z",
  "--format=%H%x09%cI%x09%B",
] as const;
const DATE_CHARACTERS = "YYYY-MM-DD".length;

/** What the evidence is read from: one checkout at one commit, and its closed work. */
export interface KnowledgeRuleEndingSource {
  root: string;
  head: string;
  /** Null for a repository that keeps no work records. */
  work: Pick<WorkLedger, "records" | "changedAt"> | null;
  now: Date;
}

/** How far the commits were read for one ending, so the next look reads only those after it. */
export interface KnowledgeRuleCommitsLooked {
  since: string;
  head: string;
  relevance: TextRelevanceKept;
}

export interface KnowledgeRuleEndingEvidence {
  facts: KnowledgeRuleEndingFact[];
  /** Whether the date the rule itself names has passed. */
  deadlinePassed: boolean;
  /**
   * What an answer depends on: which commits and work were found, which strings the files still
   * hold, and whether the rule's own date passed. A day passing or one more file with a common
   * string shows nothing by itself, so neither makes the evidence new.
   */
  digest: string;
  commitsLooked: KnowledgeRuleCommitsLooked;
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

/** Hands over each NUL-ended record of a Git command as it comes, so none of the output is kept. */
async function eachRecord(
  root: string,
  args: readonly string[],
  read: (record: string) => void,
): Promise<void> {
  const child = spawn("git", ["-C", root, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  const ended = new Promise<number | null>((settle, reject) => {
    child.once("error", reject);
    child.once("close", settle);
  });
  let complaint = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    complaint = (complaint + text).slice(0, OUTPUT_BYTES);
  });
  let rest = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => {
    const records = (rest + text).split("\0");
    rest = records.pop()!;
    records.forEach(read);
  });
  const code = await ended;
  if (code !== 0) throw new Error(`Git could not read the commits (${code}): ${complaint.trim()}`);
}

function commitOf(record: string): { hash: string; at: string; message: string } {
  const [hash = "", at = ""] = record.split("\t", 2);
  return { hash, at, message: record.slice(hash.length + at.length + 2).trim() };
}

type Unnumbered = KnowledgeRuleEndingFact extends infer Fact
  ? Fact extends { id: string }
    ? Omit<Fact, "id">
    : never
  : never;

/** What was found, and what names it whatever else of it changes. */
interface Found {
  facts: Unnumbered[];
  names: string[];
}

/** What the sentence is about, in every wording there is of it. */
const soughtWords = ({ quote, endsWhen, probes }: KnowledgeRuleEndingCandidate): string =>
  [quote, endsWhen, ...probes].join("\n");

/** Whether the commit is part of the history read now; one Git no longer has is not. */
async function holdsCommit(source: KnowledgeRuleEndingSource, commit: string): Promise<boolean> {
  try {
    await git(source.root, ["merge-base", "--is-ancestor", commit, source.head]);
    return true;
  } catch {
    // Any other fault of Git meets the whole read that follows, which reports it.
    return false;
  }
}

async function commitFacts(
  source: KnowledgeRuleEndingSource,
  candidate: KnowledgeRuleEndingCandidate,
  since: string,
  looked: KnowledgeRuleCommitsLooked | null,
): Promise<Found & { looked: KnowledgeRuleCommitsLooked }> {
  // Another start or a rewritten history makes the kept counts those of other commits.
  const before =
    looked?.since === since && (await holdsCommit(source, looked.head)) ? looked : null;
  const relevance = textRelevance(soughtWords(candidate), before?.relevance);
  const unread = before === null ? source.head : `${before.head}..${source.head}`;
  // A merge repeats what the commits it brings say.
  await eachRecord(
    source.root,
    ["log", ...COMMIT_RECORDS, "--no-merges", `--since=${since}`, unread],
    (record) => {
      const { hash, message } = commitOf(record);
      relevance.add(hash, message);
    },
  );
  const names = relevance.first(COMMITS_KEPT);
  const facts: Unnumbered[] = [];
  if (names.length > 0)
    await eachRecord(source.root, ["log", ...COMMIT_RECORDS, "--no-walk", ...names], (record) => {
      const { at, message } = commitOf(record);
      const [subject = ""] = message.split("\n", 1);
      facts.push({
        kind: "commit",
        on: isoDay(at),
        subject: subject.slice(0, MAXIMUM_SUBJECT_CHARACTERS),
        detail: message.slice(subject.length).trim().slice(0, MAXIMUM_DETAIL_CHARACTERS),
      });
    });
  return {
    facts,
    names,
    looked: { since, head: source.head, relevance: relevance.keep(COMMITS_KEPT) },
  };
}

async function filesFact(
  probe: string,
  before: KnowledgeRuleScopeTextSearch,
  now: KnowledgeRuleScopeTextSearch,
): Promise<Found> {
  const [then, held] = [await before([probe]), await now([probe])];
  if (then.length === 0 && held.length === 0) return { facts: [], names: [] };
  return {
    facts: [
      {
        kind: "files",
        probe,
        filesBefore: then.length,
        filesNow: held.length,
        examplesNow: held.slice(0, EXAMPLE_FILES).map((match) => match.path),
      },
    ],
    names: held.length > 0 ? [probe] : [],
  };
}

function workFacts(
  source: KnowledgeRuleEndingSource,
  candidate: KnowledgeRuleEndingCandidate,
  since: string,
): Found {
  if (source.work === null) return { facts: [], names: [] };
  const closed = new Map(
    workClosedSince(source.work, (record) => record.state === "done", since).map((record) => [
      record.itemId,
      record,
    ]),
  );
  const relevance = textRelevance(soughtWords(candidate));
  for (const { itemId, title, doneWhen } of closed.values())
    relevance.add(itemId, `${title}\n${doneWhen ?? ""}`);
  const names = relevance.first(WORK_KEPT);
  return {
    facts: names.map((itemId) => {
      const { closedAt, title, doneWhen } = closed.get(itemId)!;
      return { kind: "work", on: isoDay(closedAt), title, doneWhen: doneWhen ?? "" };
    }),
    names,
  };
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
  looked: KnowledgeRuleCommitsLooked | null,
) => Promise<KnowledgeRuleEndingEvidence> {
  const searches = new Map<string, KnowledgeRuleScopeTextSearch>();
  const searchAt = (commit: string) => {
    const search = searches.get(commit) ?? knowledgeRuleScopeTextSearchAt(source.root, commit);
    searches.set(commit, search);
    return search;
  };
  return async (candidate, statedAt, looked) => {
    const dayBefore = (at: string) => new Date(Date.parse(at) - WRITTEN_DOWN_WITHIN).toISOString();
    const since = dayBefore(statedAt.latest);
    const before = (
      await git(source.root, [
        ...["rev-list", "--max-count=1", `--before=${dayBefore(statedAt.earliest)}`, source.head],
      ])
    ).trim();
    const commits = await commitFacts(source, candidate, since, looked);
    const work = workFacts(source, candidate, since);
    const files: Found[] = [];
    // Without a commit from before the statement, how many files held it then is not known.
    if (before !== "")
      for (const probe of candidate.probes)
        files.push(await filesFact(probe, searchAt(before), searchAt(source.head)));
    const found = [commits, ...files, work];
    const today = isoDay(source.now.toISOString());
    const deadlinePassed = candidate.endsOn !== null && today > candidate.endsOn;
    const numbered = [
      { kind: "date" as const, today, statedOn: isoDay(statedAt.latest) },
      ...found.flatMap(({ facts }) => facts),
    ].map((fact, at) => ({ id: `fact_${at + 1}`, ...fact }) as KnowledgeRuleEndingFact);
    return {
      facts: numbered,
      deadlinePassed,
      commitsLooked: commits.looked,
      digest: sha256(
        canonicalJson({ found: found.flatMap(({ names }) => names).sort(), deadlinePassed }),
      ),
    };
  };
}
