import { execFile, execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GATE_MOMENT, MAIN_TEST_PLACE, mainTestPlace } from "../lib/ci-main-test-progress.mjs";
import { decideSupersede } from "../lib/ci-supersede-gate.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../../..");

// ADR-0741, decision 1: a main push skips its checks only for a head whose own run checks as much.
describe("superseded main push gate", () => {
  let root;
  const commits = {};
  const local = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const commit = async (name, files) => {
    for (const [path, content] of Object.entries(files)) {
      if (content === null) {
        await rm(resolve(root, path));
        continue;
      }
      await mkdir(dirname(resolve(root, path)), { recursive: true });
      await writeFile(resolve(root, path), content);
    }
    local("add", "--all");
    local("commit", "--quiet", "-m", name);
    commits[name] = local("rev-parse", "HEAD");
  };

  beforeAll(async () => {
    root = await mkdtemp(resolve(tmpdir(), "lervo-ci-supersede-"));
    local("init", "--quiet", "--initial-branch=main");
    local("config", "user.name", "CI Fixture");
    local("config", "user.email", "ci@lervo.invalid");
    await commit("base", { "src/a.js": "0\n", "docs/a.md": "0\n" });
    await commit("code", { "src/a.js": "1\n" });
    await commit("documentation", { "docs/a.md": "1\n" });
    await commit("later code", { "src/a.js": "2\n" });
    // A merge whose first-parent change is documentation, though its branch began at code.
    local("switch", "--quiet", "-c", "topic");
    await commit("topic documentation", { "docs/b.md": "1\n" });
    local("switch", "--quiet", "main");
    local("merge", "--quiet", "--no-ff", "-m", "merge documentation", "topic");
    commits["merge documentation"] = local("rev-parse", "HEAD");
    await commit("intent", { "src/a.js": "3\n", ".changes/cli.yaml": "bump: patch\n" });
    await commit("ADE code", { "apps/ade/src/a.ts": "1\n", ".changes/cli.yaml": null });
    await commit("hidden intent", {
      "src/a.js": "4\n",
      ".changes/.draft.yaml": "x\n",
    });
  });
  afterAll(async () => rm(root, { recursive: true, force: true }));

  const decide = async ({
    head,
    push = "code",
    distributionRequired = true,
    adeRequired = false,
    listed,
    fail = {},
    testPlace = async () => MAIN_TEST_PLACE.taken,
  }) => {
    const calls = [];
    const git = (args) => {
      calls.push(args.slice(0, 2).join(" "));
      if (fail[args[0]]) throw Object.assign(new Error(args[0]), { status: 128 });
      if (args[0] === "ls-remote") {
        expect(args.slice(2)).toEqual(["https://github.com/owner/lervo.git", "refs/heads/main"]);
        return `${head}\trefs/heads/main\n`;
      }
      if (args[0] === "fetch") return "";
      return execFileSync("git", args, { cwd: root, encoding: "utf8" });
    };
    const decision = await decideSupersede({
      repository: "owner/lervo",
      revision: commits[push],
      commits: listed ?? [{ author: { name: "Author" }, message: "feat: x\n\nbody" }],
      distributionRequired,
      adeRequired,
      git,
      testPlace: (asked) => {
        calls.push("main runs");
        return testPlace(asked);
      },
    });
    return { ...decision, calls };
  };

  it("runs a code push's tests when the newer head changes only documentation", async () => {
    // Bora's case (pli_8f0ea657): B runs no shards, so skipping A would leave its code untested.
    expect(await decide({ head: commits.documentation })).toMatchObject({
      superseded: false,
      reason: "head_runs_no_tests",
    });
    expect(await decide({ head: commits["merge documentation"] })).toMatchObject({
      superseded: false,
      reason: "head_runs_no_tests",
    });
    // The documentation push that follows is the head's predecessor in turn: it is skipped only
    // for a code head, whose full run tests the code before it.
    expect(await decide({ head: commits["later code"], push: "documentation" })).toMatchObject({
      superseded: true,
      reason: "head_runs_the_checks",
    });
  });

  it("skips for a newer head whose own run tests the code, and reads the main runs last", async () => {
    expect(await decide({ head: commits["later code"] })).toEqual({
      superseded: true,
      reason: "head_runs_the_checks",
      head: commits["later code"],
      calls: [
        "ls-remote --exit-code",
        "fetch --quiet",
        "diff --no-renames",
        "ls-tree --name-only",
        "main runs",
      ],
    });
    expect(await decide({ head: commits.code })).toMatchObject({
      superseded: false,
      reason: "head",
    });
  });

  it("runs the tests when no other main run carries them, or GitHub cannot say (ADR-0983)", async () => {
    // Merges that keep coming would otherwise supersede every run before its tests.
    expect(
      await decide({ head: commits["later code"], testPlace: async () => MAIN_TEST_PLACE.free }),
    ).toMatchObject({ superseded: false, reason: "no_other_run_tests" });
    expect(
      await decide({
        head: commits["later code"],
        testPlace: async () => {
          throw new Error("github_call_failed");
        },
      }),
    ).toMatchObject({ superseded: false, reason: "main_runs_unreadable" });
    // The head itself tests without a request.
    expect((await decide({ head: commits.code })).calls).not.toContain("main runs");
  });

  it("leaves a promised place to the newer waiting run, whatever the head changes (ADR-1011)", async () => {
    const testPlace = async () => MAIN_TEST_PLACE.promised;
    for (const head of [commits["later code"], commits.documentation, commits.intent])
      expect(await decide({ head, testPlace })).toMatchObject({
        superseded: true,
        reason: "newer_run_takes_the_place",
      });
  });

  it("leaves the tests to a newer run when the head changes only documentation (ADR-1024)", async () => {
    const asked = [];
    const testPlace = async ({ headRunsTheChecks }) => {
      asked.push(headRunsTheChecks);
      return MAIN_TEST_PLACE.followed;
    };
    expect(await decide({ head: commits.documentation, testPlace })).toMatchObject({
      superseded: true,
      reason: "newer_run_runs_the_checks",
    });
    await decide({ head: commits["later code"], testPlace });
    expect(asked).toEqual([false, true]);
  });

  it("promises the place only to a commit whose own run checks as much", async () => {
    const asked = {};
    const ask = (distributionRequired) =>
      decide({
        head: commits["later code"],
        distributionRequired,
        testPlace: async ({ runsTheChecks }) => {
          for (const name of ["later code", "documentation", "merge documentation", "intent"])
            asked[name] = runsTheChecks(commits[name]);
          return MAIN_TEST_PLACE.free;
        },
      });
    await ask(true);
    expect(asked).toEqual({
      "later code": true,
      documentation: false,
      "merge documentation": false,
      intent: false,
    });
    await ask(false);
    expect(asked.intent).toBe(true);
  });

  it("runs the distribution checks when the newer head's pending intent skips them", async () => {
    expect(await decide({ head: commits.intent })).toMatchObject({
      superseded: false,
      reason: "head_skips_distribution",
    });
    // A run that skips distribution itself loses nothing to that head.
    expect(await decide({ head: commits.intent, distributionRequired: false })).toMatchObject({
      superseded: true,
    });
    // The plan's `.changes/*.yaml` glob does not match a hidden file.
    expect(await decide({ head: commits["hidden intent"] })).toMatchObject({ superseded: true });
  });

  it("leaves the ADE checks only to a commit whose own run makes them (ADR-1037)", async () => {
    const later = commits["later code"];
    expect(await decide({ head: later, adeRequired: true })).toMatchObject({
      superseded: false,
      reason: "head_skips_ade",
    });
    expect(await decide({ head: later })).toMatchObject({ superseded: true });
    expect(await decide({ head: commits["ADE code"], adeRequired: true })).toMatchObject({
      superseded: true,
      reason: "head_runs_the_checks",
    });
    // Another newer run carries the push only under the same rule.
    const asked = {};
    await decide({
      head: later,
      adeRequired: true,
      testPlace: async ({ runsTheChecks, headRunsTheChecks }) => {
        asked.head = headRunsTheChecks;
        for (const name of ["later code", "ADE code"]) asked[name] = runsTheChecks(commits[name]);
        return MAIN_TEST_PLACE.free;
      },
    });
    expect(asked).toEqual({ head: false, "later code": false, "ADE code": true });
  });

  it("runs the tests whenever a read fails", async () => {
    for (const fail of [
      { "ls-remote": true },
      { fetch: true },
      { diff: true },
      { "ls-tree": true },
    ])
      expect(await decide({ head: commits["later code"], fail })).toMatchObject({
        superseded: false,
      });
    for (const head of ["", "main", "a".repeat(39)])
      expect(await decide({ head })).toMatchObject({
        superseded: false,
        reason: "head_unreadable",
      });
  });

  it("never skips a push that may bring a release preparation, and does not read the head", async () => {
    const feature = { author: { name: "A" }, message: "feat: y" };
    for (const prepared of [
      { author: { name: "lervo-release[bot]" }, message: "chore(cli): prepare release" },
      { author: { name: "Someone" }, message: "chore(ade): prepare release\n\nbody" },
    ])
      expect(await decide({ head: commits["later code"], listed: [feature, prepared] })).toEqual({
        superseded: false,
        reason: "release_preparation_possible",
        head: null,
        calls: [],
      });
    // Only the release bot prepares the CLI; GitHub lists at most 2,048 commits, so a list that
    // long may hide a preparation.
    expect(
      await decide({
        head: commits["later code"],
        listed: [{ author: { name: "Someone" }, message: "chore(cli): prepare release" }],
      }),
    ).toMatchObject({ superseded: true });
    expect(
      await decide({
        head: commits["later code"],
        listed: Array.from({ length: 2048 }, () => feature),
      }),
    ).toMatchObject({ superseded: false, reason: "release_preparation_possible" });
  });

  it("passes its own run number, so an older passed run never carries its tests", async () => {
    const run = (id, number) => ({
      id,
      run_number: number,
      head_sha: commits["hidden intent"],
      status: "completed",
      conclusion: "success",
    });
    let listed;
    const server = createServer((request, response) => {
      const jobs = [{ name: "Tests (shard 1/6)", status: "completed", conclusion: "success" }];
      response.end(JSON.stringify(request.url.includes("/jobs?") ? { jobs } : listed));
    });
    await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
    const checkout = `${root}-checkout`;
    try {
      local("clone", "--quiet", root, checkout);
      const event = resolve(checkout, "event.json");
      await writeFile(event, JSON.stringify({ commits: [] }));
      const gate = async (runs, name, env = {}) => {
        listed = { workflow_runs: runs };
        const output = resolve(checkout, name);
        await writeFile(output, "");
        const { stdout } = await promisify(execFile)(
          "node",
          [resolve(repositoryRoot, "scripts/quality/ci-supersede-gate.mjs")],
          {
            cwd: checkout,
            env: {
              ...process.env,
              // The fixture repository answers for GitHub's.
              GIT_CONFIG_COUNT: "1",
              GIT_CONFIG_KEY_0: `url.${root}.insteadOf`,
              GIT_CONFIG_VALUE_0: "https://github.com/owner/lervo.git",
              GH_TOKEN: "fixture",
              GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
              GITHUB_EVENT_PATH: event,
              GITHUB_OUTPUT: output,
              GITHUB_RUN_ID: "5",
              GITHUB_RUN_NUMBER: "50",
              GITHUB_SHA: commits.code,
              REPOSITORY: "owner/lervo",
              DISTRIBUTION_REQUIRED: "true",
              ADE_REQUIRED: "false",
              MOMENT: GATE_MOMENT.built,
              ...env,
            },
          },
        );
        return { stdout, output: await readFile(output, "utf8") };
      };
      const older = await gate([run(4, 49)], "older");
      expect(older.stdout).toContain("no_other_run_tests");
      expect(older.output).toBe("");
      expect((await gate([run(6, 51)], "newer")).output).toBe("superseded=true\n");
      // The plan's requirement and the moment reach the decision; an unknown moment decides nothing.
      const ade = await gate([run(6, 51)], "ade", { ADE_REQUIRED: "true" });
      expect(ade.stdout).toContain("head_skips_ade");
      expect(ade.output).toBe("");
      const unknown = await gate([run(6, 51)], "unknown", { MOMENT: "later" });
      expect(unknown.stdout).toContain("gate_failed");
      expect(unknown.output).toBe("");
    } finally {
      server.close();
      await rm(checkout, { recursive: true, force: true });
    }
  });

  it("succeeds without an output when the gate itself fails, so the tests run", async () => {
    const output = resolve(root, "gate-output");
    await writeFile(output, "");
    const result = spawnSync(
      "node",
      [resolve(repositoryRoot, "scripts/quality/ci-supersede-gate.mjs")],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_EVENT_PATH: resolve(root, "missing-event.json"),
          GITHUB_OUTPUT: output,
          GITHUB_SHA: commits.code,
          REPOSITORY: "owner/lervo",
        },
      },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("::warning title=Superseded gate::gate_failed");
    expect(await readFile(output, "utf8")).toBe("");
  });
});

// ADR-0983: at least one main push run carries the tests while merges keep coming.
describe("the place for main's full tests", () => {
  const shards = (status, conclusion = null) =>
    Array.from({ length: 6 }, (_, index) => ({
      name: `Tests (shard ${index + 1}/6)`,
      status,
      conclusion,
    }));
  const built = { name: "Release manifest and SBOM", status: "completed", conclusion: "success" };
  const skipped = {
    name: "Tests (shard ${{ matrix.shard }}/6)",
    status: "completed",
    conclusion: "skipped",
  };
  const ask = async (
    runs,
    runsTheChecks = () => true,
    headRunsTheChecks = true,
    moment = GATE_MOMENT.built,
  ) => {
    const calls = [];
    const api = async (path) => {
      calls.push(path);
      const run = runs.find(({ id }) => path.includes(`/runs/${id}/jobs?`));
      return run ? { jobs: run.jobs } : { workflow_runs: runs };
    };
    const place = await mainTestPlace({
      api,
      moment,
      repository: "owner/lervo",
      runId: "5",
      runNumber: 50,
      runsTheChecks,
      headRunsTheChecks,
    });
    return { place, requests: calls.length };
  };
  const run = (id, status, jobs, conclusion = null) => ({
    id,
    run_number: id * 10,
    status,
    conclusion,
    jobs,
  });

  it("counts an unfinished run whose shards exist, queued or running, older or newer", async () => {
    for (const id of [4, 6])
      for (const status of ["queued", "in_progress"])
        expect(await ask([run(id, "queued", [built, ...shards(status)])])).toEqual({
          place: MAIN_TEST_PLACE.taken,
          requests: 2,
        });
  });

  it("does not count its own run, or runs that have not reached their shards", async () => {
    // Four main runs of 2026-12-25 at once, each still before its shards.
    const waiting = [6, 4, 3].map((id) => run(id, "queued", [built]));
    expect(await ask([run(5, "in_progress", shards("queued")), ...waiting])).toEqual({
      place: MAIN_TEST_PLACE.free,
      requests: 4,
    });
    expect(await ask([run(6, "in_progress", [built, skipped])])).toMatchObject({
      place: MAIN_TEST_PLACE.free,
    });
  });

  // ADR-1037: the plan asks too, so an overtaken run starts neither its build nor its ADE checks.
  describe("asked when the plan ends", () => {
    const planned = { name: "Plan verification", status: "completed", conclusion: "success" };
    const building = { name: built.name, status: "queued", conclusion: null };
    const { taken, free } = MAIN_TEST_PLACE;
    const placeAt = async (moment, jobs) =>
      (await ask([run(4, "in_progress", jobs)], () => true, true, moment)).place;

    it("counts a run that went on to its build, which a run that has built does not", async () => {
      // GitHub lists the build job only once the jobs before it have ended.
      for (const jobs of [[planned], [planned, building]]) {
        expect(await placeAt(GATE_MOMENT.planned, jobs)).toBe(taken);
        expect(await placeAt(GATE_MOMENT.built, jobs)).toBe(free);
      }
      expect(await placeAt(GATE_MOMENT.planned, [built, ...shards("queued")])).toBe(taken);
    });

    it("does not count a run still planning, one that left, or one that cannot test", async () => {
      const lintFailed = {
        name: "ESLint and Prettier",
        status: "completed",
        conclusion: "failure",
      };
      for (const jobs of [
        [{ ...planned, status: "in_progress", conclusion: null }],
        [planned, { ...built, conclusion: "skipped" }],
        [planned, built, skipped],
        [planned, building, lintFailed],
      ])
        expect(await placeAt(GATE_MOMENT.planned, jobs)).toBe(free);
    });

    it("lets one run on to its tests however many merges follow", async () => {
      // Each push plans while it is still main's newest but one; every head checks as much.
      const runs = [];
      const wentOn = [];
      const place = (own, moment) =>
        mainTestPlace({
          api: async (path) => {
            const found = runs.find((one) => path.includes(`/runs/${one.id}/jobs?`));
            return found ? { jobs: found.jobs } : { workflow_runs: runs };
          },
          repository: "owner/lervo",
          runId: String(own.id),
          runNumber: own.run_number,
          runsTheChecks: () => true,
          headRunsTheChecks: true,
          moment,
        });
      const created_at = "2026-12-27T12:00:00Z";
      for (let id = 1; id <= 12; id += 1) runs.push({ ...run(id, "in_progress", []), created_at });
      for (const own of runs.slice(0, 11)) {
        const goesOn = (await place(own, GATE_MOMENT.planned)) === free;
        if (goesOn) wentOn.push(own);
        own.jobs = goesOn ? [planned, building] : [planned, { ...built, conclusion: "skipped" }];
      }
      expect(wentOn.map(({ id }) => id)).toEqual([1]);
      // The runs behind it keep planning and never take its tests away.
      expect(await place(wentOn[0], GATE_MOMENT.built)).toBe(free);
    });
  });

  it("does not count a testing run in which a job has failed", async () => {
    for (const conclusion of ["failure", "cancelled", "timed_out"]) {
      const jobs = [built, ...shards("in_progress")];
      jobs[2] = { ...jobs[2], status: "completed", conclusion };
      expect(await ask([run(6, "in_progress", jobs)])).toMatchObject({
        place: MAIN_TEST_PLACE.free,
      });
    }
  });

  it("counts a finished run only when it is newer and passed with its shards", async () => {
    const passed = shards("completed", "success");
    expect(await ask([run(6, "completed", passed, "success")])).toMatchObject({
      place: MAIN_TEST_PLACE.taken,
    });
    // An older pass does not hold this run's commit, and is not even read when no run waits.
    expect(await ask([run(4, "completed", passed, "success")])).toEqual({
      place: MAIN_TEST_PLACE.free,
      requests: 1,
    });
    // A documentation-only head passes without its shards.
    expect(await ask([run(6, "completed", [skipped], "success")])).toMatchObject({
      place: MAIN_TEST_PLACE.free,
    });
    for (const conclusion of ["cancelled", "failure"])
      expect(await ask([run(6, "completed", passed, conclusion)])).toEqual({
        place: MAIN_TEST_PLACE.free,
        requests: 1,
      });
  });

  // ADR-1024: c32b19e87 and 47b6a75a3 tested on 2026-12-27 while c17435d70 held the place and
  // 5efdd1f5e waited, because main's head 051ce6fca changed only documentation.
  describe("while another run holds the place and the head would not test", () => {
    const building = { name: built.name, status: "queued", conclusion: null };
    const holder = run(4, "in_progress", [built, ...shards("in_progress")]);
    const newer = (id, jobs, status = "queued", conclusion = null) => ({
      ...run(id, status, jobs, conclusion),
      head_sha: `commit-${id}`,
    });
    const place = async (runs, runsTheChecks) => (await ask(runs, runsTheChecks, false)).place;

    it("finds the newer run that will test, is testing, or has passed", async () => {
      for (const follower of [
        newer(7, [building]),
        newer(7, [built, ...shards("queued")]),
        newer(7, shards("completed", "success"), "completed", "success"),
      ])
        for (const runs of [
          [follower, holder],
          [holder, follower],
        ])
          expect(await place(runs)).toBe(MAIN_TEST_PLACE.followed);
      // A newer run that tests holds the place itself.
      expect(await place([newer(7, [built, ...shards("queued")])])).toBe(MAIN_TEST_PLACE.followed);
    });

    it("finds none in an older run, or one that checks less or cannot test any more", async () => {
      expect(await place([holder])).toBe(MAIN_TEST_PLACE.taken);
      expect(await place([newer(3, [building]), holder])).toBe(MAIN_TEST_PLACE.taken);
      expect(await place([newer(7, [building]), holder], () => false)).toBe(MAIN_TEST_PLACE.taken);
      const lintFailed = {
        name: "ESLint and Prettier",
        status: "completed",
        conclusion: "failure",
      };
      for (const jobs of [
        [built, skipped],
        [building, lintFailed],
        [built, lintFailed, ...shards("in_progress")],
      ])
        expect(await place([newer(7, jobs), holder])).toBe(MAIN_TEST_PLACE.taken);
      for (const conclusion of ["cancelled", "failure"])
        expect(await place([newer(7, [building], "completed", conclusion), holder])).toBe(
          MAIN_TEST_PLACE.taken,
        );
    });

    it("leaves the newest code run to test once every older one has left", async () => {
      // The place is held throughout, and only documentation follows run 7.
      const runs = [3, 5, 7].map((id) => newer(id, [building]));
      const places = {};
      for (const own of runs) {
        places[own.id] = await mainTestPlace({
          moment: GATE_MOMENT.built,
          api: async (path) => {
            const found = [...runs, holder].find((one) => path.includes(`/runs/${one.id}/jobs?`));
            return found ? { jobs: found.jobs } : { workflow_runs: [...runs, holder] };
          },
          repository: "owner/lervo",
          runId: String(own.id),
          runNumber: own.run_number,
          runsTheChecks: () => true,
          headRunsTheChecks: false,
        });
        own.jobs = [built, skipped];
      }
      expect(places).toEqual({
        3: MAIN_TEST_PLACE.followed,
        5: MAIN_TEST_PLACE.followed,
        7: MAIN_TEST_PLACE.taken,
      });
    });
  });

  // ADR-1011: the newest run that was waiting when the place came free takes it.
  describe("once the last testing run has ended", () => {
    const at = (minute) => new Date(Date.UTC(2026, 11, 26, 12, minute)).toISOString();
    const endedAt = (minute, conclusion = "success") =>
      shards("completed", conclusion).map((job) => ({ ...job, completed_at: at(minute) }));
    const building = { name: built.name, status: "queued", conclusion: null };
    const waiting = (id, created, jobs = [building]) => ({
      ...run(id, "queued", jobs),
      head_sha: `commit-${id}`,
      created_at: at(created),
    });
    const finished = (id, updated, jobs, conclusion = "success") => ({
      ...run(id, "completed", jobs, conclusion),
      updated_at: at(updated),
    });
    const tested = finished(1, 40, endedAt(30));

    it("promises it to a newer run that waited, and not to one merged later", async () => {
      expect(await ask([waiting(7, 29), tested])).toMatchObject({
        place: MAIN_TEST_PLACE.promised,
      });
      expect(await ask([waiting(7, 31), tested])).toMatchObject({ place: MAIN_TEST_PLACE.free });
      // An older waiting run would test less than this one.
      expect(await ask([waiting(4, 10), tested])).toMatchObject({ place: MAIN_TEST_PLACE.free });
    });

    it("gives it to exactly one of the waiting runs while merges go on", async () => {
      // Every run asks at its own build's end; those that leave no longer wait.
      const created = { 3: 5, 5: 10, 6: 20, 7: 29, 8: 31, 9: 33 };
      const runs = Object.entries(created).map(([id, minute]) => waiting(Number(id), minute));
      const places = {};
      for (const id of [3, 5, 6, 7]) {
        const own = String(id);
        places[id] = await mainTestPlace({
          moment: GATE_MOMENT.built,
          api: async (path) => {
            const found = [...runs, tested].find((one) => path.includes(`/runs/${one.id}/jobs?`));
            return found ? { jobs: found.jobs } : { workflow_runs: [...runs, tested] };
          },
          repository: "owner/lervo",
          runId: own,
          runNumber: id * 10,
          runsTheChecks: () => true,
          headRunsTheChecks: true,
        });
        runs.find((one) => one.id === id).jobs = [built, skipped];
      }
      expect(places).toEqual({
        3: MAIN_TEST_PLACE.promised,
        5: MAIN_TEST_PLACE.promised,
        6: MAIN_TEST_PLACE.promised,
        7: MAIN_TEST_PLACE.free,
      });
    });

    it("counts an older run's place as free when its last shard ends", async () => {
      // Run 97a917dca passed its shards at 16:35Z and waited over 18 minutes for its last jobs.
      const bookkeeping = { name: "Test reuse shadow", status: "queued", conclusion: null };
      const older = run(4, "queued", [built, ...endedAt(30), bookkeeping]);
      expect(await ask([older])).toMatchObject({ place: MAIN_TEST_PLACE.free });
      expect(await ask([waiting(7, 29), older])).toMatchObject({
        place: MAIN_TEST_PLACE.promised,
      });
      expect(await ask([waiting(7, 31), older])).toMatchObject({ place: MAIN_TEST_PLACE.free });
      const newer = { ...older, id: 6, run_number: 60 };
      expect(await ask([newer])).toMatchObject({ place: MAIN_TEST_PLACE.taken });
    });

    it("counts a failed run's place as free from its first failure", async () => {
      const jobs = endedAt(30);
      jobs[0] = { ...jobs[0], conclusion: "failure", completed_at: at(20) };
      jobs[1] = { ...jobs[1], conclusion: "failure" };
      const broken = finished(1, 40, jobs, "failure");
      expect(await ask([waiting(7, 19), broken])).toMatchObject({
        place: MAIN_TEST_PLACE.promised,
      });
      expect(await ask([waiting(7, 25), broken])).toMatchObject({ place: MAIN_TEST_PLACE.free });
    });

    it("passes over a run that can no longer test, or would check less", async () => {
      for (const jobs of [
        [built, skipped],
        [{ ...built, conclusion: "skipped" }],
        [{ ...built, conclusion: "cancelled" }],
        [building, { name: "ESLint and Prettier", status: "completed", conclusion: "failure" }],
      ])
        expect(await ask([waiting(7, 29, jobs), tested])).toMatchObject({
          place: MAIN_TEST_PLACE.free,
        });
      const asked = [];
      const only = (commit) => {
        asked.push(commit);
        return commit === "commit-6";
      };
      expect(await ask([waiting(6, 20), waiting(7, 29), tested], only)).toMatchObject({
        place: MAIN_TEST_PLACE.promised,
      });
      expect(asked).toEqual(["commit-7", "commit-6"]);
      expect(await ask([waiting(7, 29), tested], () => false)).toMatchObject({
        place: MAIN_TEST_PLACE.free,
      });
    });

    it("promises nothing when no run it reads has tested", async () => {
      const left = finished(3, 28, [built, skipped], "cancelled");
      expect(await ask([waiting(7, 5), left])).toMatchObject({ place: MAIN_TEST_PLACE.free });
    });

    it("reads ended runs newest first and stops at the last place given back", async () => {
      const left = finished(3, 45, [built, skipped], "cancelled");
      const earlier = [2, 1].map((id) => finished(id, 25, endedAt(20)));
      // The runs, the waiting run, the superseded run and the run that tested last.
      expect(await ask([waiting(7, 29), left, ...earlier, { ...tested, id: 4 }])).toEqual({
        place: MAIN_TEST_PLACE.promised,
        requests: 4,
      });
    });
  });
});
