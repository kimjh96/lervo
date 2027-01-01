import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { judgesTests } from "../lib/ci-test-selection.mjs";
import { MAIN_RED_REF } from "../lib/main-guard.mjs";
import { gitPort, writeMainRed } from "../lib/main-red-marker.mjs";
import { proofsFoundWrong, STOPPED_BY } from "../lib/proof-finding.mjs";
import {
  endProofStop,
  parseProofStop,
  PROOF_STOP_REF,
  proofStopFor,
  readProofStop,
  stopProofs,
} from "../lib/proof-stop.mjs";

const A = "packages/one/test/a.test.ts";
const B = "packages/one/test/b.test.ts";
const MAIN_REF = "refs/remotes/origin/main";
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A clone of a bare remote whose `main` has the commits of `names`, oldest first. */
function repository(...names) {
  const root = mkdtempSync(join(tmpdir(), "lervo-proof-stop-"));
  roots.push(root);
  const work = join(root, "work");
  const remote = join(root, "remote.git");
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch", "main", remote]);
  execFileSync("git", ["clone", "--quiet", remote, work], { stdio: "ignore" });
  const run = (...args) => execFileSync("git", args, { cwd: work, encoding: "utf8" }).trim();
  const identity = ["-c", "user.name=CI Fixture", "-c", "user.email=ci@lervo.invalid"];
  const commits = names.map((name) => {
    run(...identity, "commit", "--quiet", "--allow-empty", "-m", name);
    return run("rev-parse", "HEAD");
  });
  run("push", "--quiet", "origin", "HEAD:main");
  run("fetch", "--quiet", "origin");
  return { git: gitPort(work), run, commits };
}
const at = (minute) => new Date(Date.UTC(2027, 0, 1, 10, minute));
const missed = (...files) => files.map((file) => ({ file, run: 3 }));
/** What `run` of `commit` found of `files`. */
const found = (commit, run, ...files) => ({
  cause: STOPPED_BY.missed,
  missed: missed(...files),
  commit,
  run,
});
/** The mark of a `main` that is red at `commit`. */
const redAt = (commit) => ({
  schemaVersion: 1,
  redCommit: commit,
  lastRedCommit: commit,
  failedJobs: [],
  failedFiles: [B],
  selectFull: false,
});

describe("the stop of every proof (ADR-1215)", () => {
  it("stands for every tree, and says why", () => {
    const { git, commits } = repository("red", "later");
    expect(proofStopFor(git, commits[1])).toBe(null);
    stopProofs(git, { found: found(commits[0], 7, A), now: at(0) });
    const stop = { detail: "proof_missed 7", read: true };
    expect(proofStopFor(git, commits[1])).toEqual(stop);
    // Also for one that Git here does not know.
    expect(proofStopFor(git, "f".repeat(40))).toEqual(stop);
  });

  it("keeps its time and its run when a second miss adds files", () => {
    const { git, commits } = repository("red", "later");
    stopProofs(git, { found: found(commits[0], 7, A), now: at(0) });
    stopProofs(git, { found: found(commits[1], 9, A, B), now: at(30) });
    expect(readProofStop(git).marker).toMatchObject({
      run: 7,
      at: at(0).toISOString(),
      missed: missed(A, B),
    });
  });

  it("says miss once one of its runs was a miss, and reaches up to its newest commit", () => {
    const { git, commits } = repository("red", "later", "repair");
    const unjudged = { ...found(commits[0], 7), cause: STOPPED_BY.unjudged };
    stopProofs(git, { found: unjudged, now: at(0) });
    stopProofs(git, { found: found(commits[1], 9, A), now: at(5) });
    // A guard that is late with an older run takes nothing back.
    stopProofs(git, { found: unjudged, now: at(9) });
    expect(readProofStop(git).marker).toMatchObject({
      cause: STOPPED_BY.missed,
      commit: commits[1],
      missed: missed(A),
    });
  });

  it("is the same after the same finding was written twice", () => {
    const { git, commits } = repository("red");
    const write = (minute) => stopProofs(git, { found: found(commits[0], 7, A), now: at(minute) });
    expect(write(5)).toEqual(write(0));
  });

  it("ends for the trees that hold the repair, and for no older one", () => {
    const { git, commits } = repository("red", "repair", "later");
    stopProofs(git, { found: found(commits[0], 7, A), now: at(0) });
    endProofStop(git, { commit: commits[1], mainRef: MAIN_REF });
    expect(proofStopFor(git, commits[0])).not.toBe(null);
    expect(proofStopFor(git, commits[1])).toBe(null);
    expect(proofStopFor(git, commits[2])).toBe(null);
  });

  it("begins anew for a miss after the repair, but not for a late one from before it", () => {
    const { git, commits } = repository("red", "repair", "later");
    stopProofs(git, { found: found(commits[0], 7, A), now: at(0) });
    endProofStop(git, { commit: commits[1], mainRef: MAIN_REF });
    stopProofs(git, { found: found(commits[0], 8, B), now: at(10) });
    expect(proofStopFor(git, commits[2])).toBe(null);
    stopProofs(git, { found: found(commits[2], 9, B), now: at(20) });
    expect(proofStopFor(git, commits[2])).toEqual({ detail: "proof_missed 9", read: true });
  });

  it("refuses a repair that is not on main, and one when nothing is stopped", () => {
    const { git, run, commits } = repository("red");
    const end = (commit) => () => endProofStop(git, { commit, mainRef: MAIN_REF });
    expect(end(commits[0])).toThrow("proof_stop_absent");
    stopProofs(git, { found: found(commits[0], 7, A), now: at(0) });
    const elsewhere = run("commit-tree", `${commits[0]}^{tree}`, "-m", "elsewhere");
    expect(end(elsewhere)).toThrow("proof_stop_repair_not_on_main");
    expect(proofStopFor(git, commits[0])).not.toBe(null);
  });

  it("refuses a repair that the run with the miss already held", () => {
    const { git, commits } = repository("before", "red", "later", "repair");
    stopProofs(git, { found: found(commits[1], 7, A), now: at(0) });
    const end = (commit) => () => endProofStop(git, { commit, mainRef: MAIN_REF });
    for (const held of commits.slice(0, 2)) expect(end(held)).toThrow("proof_stop_repair_too_old");
    // A later miss before the repair moves what counts as too old.
    stopProofs(git, { found: found(commits[2], 9, A), now: at(5) });
    expect(end(commits[2])).toThrow("proof_stop_repair_too_old");
    end(commits[3])();
    expect(proofStopFor(git, commits[3])).toBe(null);
  });

  it("stands while it does not read, and is never written over then", () => {
    const { git, run, commits } = repository("red");
    run("push", "--quiet", "origin", `${commits[0]}:${PROOF_STOP_REF}`);
    expect(proofStopFor(git, commits[0])).toEqual({ detail: "proof_stop_unreadable", read: false });
    const write = () => stopProofs(git, { found: found(commits[0], 7, A), now: at(0) });
    expect(write).toThrow("proof_stop_unreadable");
  });

  it("stands from the mark of a red main alone, whatever the written stop says", () => {
    const { git, run, commits } = repository("red", "repair", "later");
    const owing = { ...redAt(commits[2]), unwrittenStop: found(commits[2], 9, B) };
    const stands = { detail: "proof_missed 9", read: true };
    const marked = writeMainRed(git, redAt(commits[2]), null);
    expect(proofStopFor(git, commits[2])).toBe(null);
    writeMainRed(git, owing, marked);
    expect(proofStopFor(git, commits[2])).toEqual(stands);
    stopProofs(git, { found: found(commits[0], 7, A), now: at(0) });
    endProofStop(git, { commit: commits[1], mainRef: MAIN_REF });
    expect(proofStopFor(git, commits[2])).toEqual(stands);
    run("push", "--quiet", "--force", "origin", `${commits[0]}:${PROOF_STOP_REF}`);
    expect(proofStopFor(git, commits[2])).toEqual(stands);
  });

  it("is unknown while the mark of a red main does not read", () => {
    const { git, run, commits } = repository("red");
    run("push", "--quiet", "origin", `${commits[0]}:${MAIN_RED_REF}`);
    expect(proofStopFor(git, commits[0])).toEqual({ detail: "main_red_unreadable", read: false });
  });

  it("reads again after another guard wrote first", () => {
    const { git, commits } = repository("red");
    let raced = false;
    const racing = (args, input) => {
      if (args[0] === "push" && !raced) {
        raced = true;
        stopProofs(git, { found: found(commits[0], 7, A), now: at(0) });
      }
      return git(args, input);
    };
    stopProofs(racing, { found: found(commits[0], 9, B), now: at(1) });
    expect(readProofStop(git).marker).toMatchObject({ run: 7, missed: missed(A, B) });
  });

  it("is not read from text that the guard did not write", () => {
    const stop = { schemaVersion: 1, ...found("a".repeat(40), 7, A) };
    const whole = { ...stop, at: at(0).toISOString(), repairedBy: null };
    expect(parseProofStop(JSON.stringify(whole))).toEqual(whole);
    for (const broken of [
      { at: "soon" },
      { cause: "other" },
      { commit: "main" },
      { run: "7" },
      { missed: [{ file: "../x", run: 3 }] },
      { repairedBy: undefined },
      { schemaVersion: 2 },
    ])
      expect(parseProofStop(JSON.stringify({ ...whole, ...broken }))).toBe(null);
    expect(parseProofStop("{")).toBe(null);
  });

  it("is judged by files whose change runs every test", () => {
    for (const name of ["proof-stop", "proof-finding", "marker-ref"])
      expect(judgesTests(`scripts/quality/lib/${name}.mjs`), name).toBe(true);
  });
});

describe("what a failed run of main says of the proofs", () => {
  const commit = "a".repeat(40);
  const judged = (misses, decides = true) =>
    proofsFoundWrong({
      misses: misses && { attempt: 2, complete: true, missed: [], ...misses },
      ...{ attempt: 2, decides, commit, run: 7 },
    });

  it("is a miss whenever a proof stood for a failed file", () => {
    const miss = found(commit, 7, A);
    expect(judged({ missed: missed(A) })).toEqual(miss);
    expect(judged({ missed: missed(A), complete: false }, false)).toEqual(miss);
  });

  it("is nothing when every failed file was named and none had a proof", () => {
    expect(judged({})).toBe(null);
  });

  it("is unknown without a whole record of this attempt, once proofs decide", () => {
    const unjudged = { ...found(commit, 7), cause: STOPPED_BY.unjudged };
    expect(judged({ complete: false })).toEqual(unjudged);
    expect(judged(null)).toEqual(unjudged);
    expect(judged({ attempt: 1, missed: missed(A) })).toEqual(unjudged);
    expect(judged(null, false)).toBe(null);
  });
});
