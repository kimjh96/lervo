import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { judgesTests } from "../lib/ci-test-selection.mjs";
import { gitPort } from "../lib/main-red-marker.mjs";
import {
  endProofStop,
  parseProofStop,
  PROOF_STOP_REF,
  proofsFoundWrong,
  proofStopFor,
  readProofStop,
  STOPPED_BY,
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
const missed = (...files) => ({
  cause: STOPPED_BY.missed,
  missed: files.map((file) => ({ file, run: 3 })),
});

describe("the stop of every proof (ADR-1215)", () => {
  it("stands for every tree, and says since when and why", () => {
    const { git, commits } = repository("red", "later");
    expect(proofStopFor(git, commits[1])).toBe(null);
    stopProofs(git, { found: missed(A), commit: commits[0], run: 7, now: at(0) });
    const stop = { detail: "proof_missed 7", at: at(0).toISOString() };
    expect(proofStopFor(git, commits[1])).toEqual(stop);
    // Also for one that Git here does not know.
    expect(proofStopFor(git, "f".repeat(40))).toEqual(stop);
  });

  it("keeps its time and its run when a second miss adds files", () => {
    const { git, commits } = repository("red", "later");
    stopProofs(git, { found: missed(A), commit: commits[0], run: 7, now: at(0) });
    stopProofs(git, { found: missed(A, B), commit: commits[1], run: 9, now: at(30) });
    expect(readProofStop(git).marker).toMatchObject({
      run: 7,
      at: at(0).toISOString(),
      missed: missed(A, B).missed,
    });
  });

  it("ends for the trees that hold the repair, and for no older one", () => {
    const { git, commits } = repository("red", "repair", "later");
    stopProofs(git, { found: missed(A), commit: commits[0], run: 7, now: at(0) });
    endProofStop(git, { commit: commits[1], mainRef: MAIN_REF });
    expect(proofStopFor(git, commits[0])).not.toBe(null);
    expect(proofStopFor(git, commits[1])).toBe(null);
    expect(proofStopFor(git, commits[2])).toBe(null);
  });

  it("begins anew for a miss after the repair, but not for a late one from before it", () => {
    const { git, commits } = repository("red", "repair", "later");
    stopProofs(git, { found: missed(A), commit: commits[0], run: 7, now: at(0) });
    endProofStop(git, { commit: commits[1], mainRef: MAIN_REF });
    stopProofs(git, { found: missed(B), commit: commits[0], run: 8, now: at(10) });
    expect(proofStopFor(git, commits[2])).toBe(null);
    stopProofs(git, { found: missed(B), commit: commits[2], run: 9, now: at(20) });
    expect(proofStopFor(git, commits[2])).toEqual({
      detail: "proof_missed 9",
      at: at(20).toISOString(),
    });
  });

  it("refuses a repair that is not on main, and one when nothing is stopped", () => {
    const { git, run, commits } = repository("red");
    const end = (commit) => () => endProofStop(git, { commit, mainRef: MAIN_REF });
    expect(end(commits[0])).toThrow("proof_stop_absent");
    stopProofs(git, { found: missed(A), commit: commits[0], run: 7, now: at(0) });
    const elsewhere = run("commit-tree", `${commits[0]}^{tree}`, "-m", "elsewhere");
    expect(end(elsewhere)).toThrow("proof_stop_repair_not_on_main");
    expect(proofStopFor(git, commits[0])).not.toBe(null);
  });

  it("stands while it does not read, and is never written over then", () => {
    const { git, run, commits } = repository("red");
    run("push", "--quiet", "origin", `${commits[0]}:${PROOF_STOP_REF}`);
    expect(proofStopFor(git, commits[0])).toEqual({ detail: "proof_stop_unreadable", at: null });
    const write = () =>
      stopProofs(git, { found: missed(A), commit: commits[0], run: 7, now: at(0) });
    expect(write).toThrow("proof_stop_unreadable");
  });

  it("reads again after another guard wrote first", () => {
    const { git, commits } = repository("red");
    let raced = false;
    const racing = (args, input) => {
      if (args[0] === "push" && !raced) {
        raced = true;
        stopProofs(git, { found: missed(A), commit: commits[0], run: 7, now: at(0) });
      }
      return git(args, input);
    };
    stopProofs(racing, { found: missed(B), commit: commits[0], run: 9, now: at(1) });
    expect(readProofStop(git).marker).toMatchObject({ run: 7, missed: missed(A, B).missed });
  });

  it("is not read from text that the guard did not write", () => {
    const stop = { schemaVersion: 1, ...missed(A), commit: "a".repeat(40), run: 7 };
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
    expect(judgesTests("scripts/quality/lib/proof-stop.mjs")).toBe(true);
    expect(judgesTests("scripts/quality/lib/marker-ref.mjs")).toBe(true);
  });
});

describe("what a failed run of main says of the proofs", () => {
  const misses = (over) => ({ attempt: 2, complete: true, missed: [], ...over });
  const found = (over, decides = true) =>
    proofsFoundWrong({ misses: over && misses(over), attempt: 2, decides });

  it("is a miss whenever a proof stood for a failed file", () => {
    expect(found(missed(A))).toEqual(missed(A));
    expect(found({ ...missed(A), complete: false }, false)).toEqual(missed(A));
  });

  it("is nothing when every failed file was named and none had a proof", () => {
    expect(found({})).toBe(null);
  });

  it("is unknown without a whole record of this attempt, once proofs decide", () => {
    const unjudged = { cause: STOPPED_BY.unjudged, missed: [] };
    expect(found({ complete: false })).toEqual(unjudged);
    expect(found(null)).toEqual(unjudged);
    expect(found({ attempt: 1, ...missed(A) })).toEqual(unjudged);
    expect(found(null, false)).toBe(null);
  });
});
