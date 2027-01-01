import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, it } from "vitest";
import { parse } from "yaml";

import {
  ACTIONS_LOGIN,
  AFTER_CHECK,
  AFTER_MERGE,
  followsTitle,
  HOLD_TITLE,
  MERGED_ADE_RELEASE_TITLE,
  pushPathsOf,
  startMainFollowUps,
} from "../lib/main-follow-ups.mjs";

const HEAD = "b".repeat(40);
const BEFORE = "a".repeat(40);
const RELEASE_NOTES = ".changes/ade/current-release.md";
const CHANNEL_SOURCE = "packages/event-store-sqlite/src/index.ts";
const EVERY_COMMIT = ["code-quality.yml", "commit-convention.yml", "code-quality-main-moved.yml"];
const PREPARATIONS = ["release-preparation.yml", "ade-release-preparation.yml"];
const CUT = new Error("the run was cut off");

const WORKFLOWS = resolve(import.meta.dirname, "../../../.github/workflows");
const workflowText = (name) => readFileSync(resolve(WORKFLOWS, name), "utf8");

const NOW = Date.parse("2027-01-01T00:00:00Z");
const HOUR_MS = 60 * 60_000;
/** When something happened `hours` before the step, as GitHub writes it. */
const ago = (hours) => new Date(NOW - hours * HOUR_MS).toISOString();
const main = {
  event: "push",
  head_branch: "main",
  head_sha: HEAD,
  display_title: "a merge",
  created_at: ago(0),
};
/** The ended check of an earlier merge, as the landing step dispatched it. */
const ended = (overrides = {}) => ({
  ...main,
  id: 70,
  created_at: ago(1),
  run_attempt: 1,
  event: "workflow_dispatch",
  head_sha: BEFORE,
  status: "completed",
  conclusion: "success",
  actor: { login: ACTIONS_LOGIN },
  ...overrides,
});

/**
 * GitHub with the runs of each workflow. A dispatched run is listed after `lag` further reads.
 * `cut` ends the step at that dispatch, before it (`refused`) or after it (`unanswered`).
 */
function github({
  runs = {},
  mergedBy = ACTIONS_LOGIN,
  lag = 0,
  cut = null,
  late = false,
  mergedAt = ago(0),
} = {}) {
  const listed = structuredClone(runs);
  const hidden = [];
  const dispatched = [];
  const titleOf = (workflow, inputs) => {
    if (inputs.run_id)
      return `Follower${followsTitle({ id: inputs.run_id, run_attempt: inputs.run_attempt })}`;
    if (workflow === "code-quality-main-moved.yml") return `${HOLD_TITLE}${inputs.before}`;
    return workflow === "ade-release.yml" ? MERGED_ADE_RELEASE_TITLE : "a dispatch";
  };
  const api = async (path, { method = "GET", body } = {}) => {
    const url = new URL(path, "https://api.invalid/");
    const [, workflow, kind] =
      /\/actions\/workflows\/([^/]+)\/(runs|dispatches)$/u.exec(url.pathname) ?? [];
    if (kind === "dispatches") {
      assert.equal(method, "POST");
      assert.equal(body.ref, "main");
      const at = dispatched.length;
      if (cut?.at === at && cut.how === "refused") throw CUT;
      dispatched.push([workflow, body.inputs]);
      hidden.push({
        workflow,
        reads: lag,
        run: {
          ...main,
          event: "workflow_dispatch",
          display_title: titleOf(workflow, body.inputs),
        },
      });
      if (cut?.at === at) throw CUT;
      return null;
    }
    if (kind === "runs") {
      for (const entry of hidden.filter((each) => each.workflow === workflow)) {
        if (entry.reads > 0) entry.reads -= 1;
        else {
          (listed[workflow] ??= []).unshift(entry.run);
          hidden.splice(hidden.indexOf(entry), 1);
        }
      }
      const query = url.searchParams;
      const matching = (listed[workflow] ?? []).filter(
        (run) =>
          (!query.get("head_sha") || run.head_sha === query.get("head_sha")) &&
          (!query.get("event") || run.event === query.get("event")) &&
          (!query.get("status") || run.status === query.get("status")) &&
          `>=${run.created_at}` >= query.get("created"),
      );
      const size = Number(query.get("per_page"));
      const from = (Number(query.get("page")) - 1) * size;
      return { workflow_runs: matching.slice(from, from + size) };
    }
    // For some seconds after a merge GitHub still answers with the `main` before it.
    if (late && /\/commits\/(?:main|[^/]+\/pulls)$/u.test(url.pathname))
      return url.pathname.endsWith("/pulls")
        ? []
        : { sha: BEFORE, parents: [{ sha: "c" }], commit: { committer: { date: mergedAt } } };
    if (/\/commits\/(?:main|b{40})$/u.test(url.pathname))
      return { sha: HEAD, parents: [{ sha: BEFORE }], commit: { committer: { date: mergedAt } } };
    if (url.pathname.endsWith(`/commits/${HEAD}/pulls`))
      return [{ number: 7, merge_commit_sha: mergedBy === null ? BEFORE : HEAD }];
    assert.ok(url.pathname.endsWith("/pulls/7"), path);
    return { merged_by: { login: mergedBy } };
  };
  return { api, dispatched };
}

const start = (hub, { changed = [], merged, sleep = async () => {} } = {}) =>
  startMainFollowUps({
    api: hub.api,
    repository: "o/r",
    merged,
    changedPaths: (from, to) => {
      assert.deepEqual([from, to], [BEFORE, HEAD]);
      return changed;
    },
    workflowText,
    log: () => {},
    sleep,
    now: () => NOW,
  });
const names = ({ dispatched }) => dispatched.map(([workflow]) => workflow);

describe("what follows a merge made with the Actions token (ADR-1192)", () => {
  it("starts what a push starts, with the commit main moved from", async () => {
    const hub = github();
    assert.deepEqual(await start(hub), EVERY_COMMIT);
    assert.deepEqual(hub.dispatched, [
      ["code-quality.yml", { base_sha: BEFORE }],
      ["commit-convention.yml", { before: BEFORE }],
      ["code-quality-main-moved.yml", { before: BEFORE }],
    ]);
  });

  it("starts it for the merge just made before GitHub says where that commit belongs", async () => {
    assert.deepEqual(await start(github({ late: true })), []);
    assert.deepEqual(await start(github({ late: true }), { merged: HEAD }), EVERY_COMMIT);
  });

  it("starts the workflows of a path only when the merge changed it", async () => {
    const channel = github();
    await start(channel, { changed: [CHANNEL_SOURCE] });
    assert.deepEqual(names(channel), [...EVERY_COMMIT, "event-channel-windows.yml"]);
    const release = github();
    await start(release, { changed: [RELEASE_NOTES, "packages/event-store-sqlite-x/a.ts"] });
    assert.deepEqual(names(release), [...EVERY_COMMIT, "ade-release.yml"]);
  });

  it("starts nothing for a merge or push of a person, whose own runs GitHub starts", async () => {
    for (const mergedBy of ["someone", null])
      assert.deepEqual(await start(github({ mergedBy })), []);
  });

  it("starts only what is missing, and tells it from other runs on the commit", async () => {
    const dispatch = { ...main, event: "workflow_dispatch" };
    const hub = github({
      runs: {
        "code-quality.yml": [{ ...main, event: "schedule" }],
        "commit-convention.yml": [dispatch],
        "code-quality-main-moved.yml": [{ ...dispatch, display_title: "a sweep" }],
        "ade-release.yml": [{ ...dispatch, display_title: "ADE release pinned to PR #9" }],
      },
    });
    assert.deepEqual(await start(hub, { changed: [RELEASE_NOTES] }), [
      "code-quality.yml",
      "code-quality-main-moved.yml",
      "ade-release.yml",
    ]);
  });
});

describe("what follows an ended check of main that the token started (ADR-1192)", () => {
  const only = (check) => github({ mergedBy: null, runs: { "code-quality.yml": [check] } });

  it("starts what the conclusion asks for", async () => {
    for (const [conclusion, expected] of [
      ["success", ["main-guard.yml", ...PREPARATIONS]],
      ["failure", ["main-guard.yml", "release-preparation.yml"]],
      ["cancelled", ["main-guard.yml"]],
    ]) {
      const hub = only(ended({ conclusion }));
      assert.deepEqual(await start(hub), expected, conclusion);
      for (const [, inputs] of hub.dispatched)
        assert.deepEqual(inputs, { run_id: "70", run_attempt: "1" });
    }
  });

  it("follows each attempt once", async () => {
    const hub = only(ended({ run_attempt: 2 }));
    hub.api = ((api) => async (path, options) => {
      const answer = await api(path, options);
      if (path.includes("main-guard.yml/runs"))
        answer.workflow_runs.push({
          ...main,
          display_title: `Main guard${followsTitle({ id: 70, run_attempt: 1 })}`,
        });
      return answer;
    })(hub.api);
    assert.deepEqual(await start(hub), ["main-guard.yml", ...PREPARATIONS]);
    assert.deepEqual(await start(hub), []);
  });

  it("leaves a check that goes on, a push's, and a person's own to GitHub", async () => {
    for (const other of [
      { status: "in_progress", conclusion: null },
      { event: "push" },
      { actor: { login: "someone" } },
    ])
      assert.deepEqual(await start(only(ended(other))), [], JSON.stringify(other));
  });
});

describe("a main that stays quiet (ADR-1192)", () => {
  /** Ended checks with every follower, then `hours` of nothing but a run every 15 minutes. */
  const quiet = (hours) => {
    const checks = Array.from({ length: 10 }, (_, index) =>
      ended({ id: 100 - index, created_at: ago(hours + index / 10) }),
    );
    const timer = Array.from({ length: hours * 4 }, (_, index) => ({
      ...main,
      event: "schedule",
      created_at: ago(index / 4),
    }));
    const sweeps = timer.map((run) => ({ ...run, event: "workflow_dispatch" }));
    const after = (check) => ({
      ...main,
      display_title: `Follower${followsTitle(check)}`,
      created_at: check.created_at,
    });
    const own = { ...main, event: "workflow_dispatch", created_at: ago(hours) };
    const followers = [...timer, ...checks.map(after)];
    return github({
      mergedAt: ago(hours),
      runs: {
        ...Object.fromEntries(AFTER_CHECK.map(({ workflow }) => [workflow, followers])),
        "code-quality.yml": [own, ...checks],
        "commit-convention.yml": [own],
        "code-quality-main-moved.yml": [...sweeps, { ...own, display_title: `${HOLD_TITLE}x` }],
      },
    });
  };

  it("starts nothing a second time, however many runs came after", async () => {
    for (const hours of [1, 5, 6, 7, 24, 25, 48, 72])
      assert.deepEqual(await start(quiet(hours)), [], `${hours} h`);
  });

  it("reads past the first page before it calls a run missing", async () => {
    const busy = Array.from({ length: 250 }, () => ({ ...main, event: "schedule" }));
    const follower = { ...main, display_title: `Main guard${followsTitle(ended())}` };
    const hub = github({
      mergedBy: null,
      runs: { "code-quality.yml": [ended()], "main-guard.yml": [...busy, follower] },
    });
    assert.deepEqual(await start(hub), PREPARATIONS);
  });
});

describe("a step that was cut off or repeated (ADR-1192)", () => {
  const scene = (options) => github({ runs: { "code-quality.yml": [ended()] }, ...options });
  const changed = [RELEASE_NOTES, CHANNEL_SOURCE];
  const whole = [
    ...AFTER_MERGE.map(({ workflow }) => workflow),
    ...AFTER_CHECK.map(({ workflow }) => workflow),
  ];

  it("is continued with nothing lost or done twice, wherever it ended", async () => {
    for (let at = 0; at < whole.length; at += 1)
      for (const how of ["refused", "unanswered"]) {
        const cut = { at, how };
        const hub = scene({ cut });
        await assert.rejects(start(hub, { changed }), CUT);
        cut.at = -1;
        await start(hub, { changed });
        assert.deepEqual(names(hub), whole, `${how} at ${at}`);
        assert.deepEqual(await start(hub, { changed }), []);
      }
  });

  it("does not end before GitHub lists what it started, so the next one starts nothing twice", async () => {
    const hub = scene({ lag: 3 });
    let pauses = 0;
    await start(hub, { changed, sleep: async () => void (pauses += 1) });
    assert.equal(pauses, 3 * whole.length);
    assert.deepEqual(await start(hub, { changed }), []);
    assert.deepEqual(names(hub), whole);
  });

  it("fails when GitHub never lists a run it took", async () => {
    await assert.rejects(
      start(scene({ lag: Infinity })),
      /dispatched_run_unlisted: .* code-quality\.yml /u,
    );
  });
});

describe("the workflows it starts", () => {
  const read = async (name) => parse(await readFile(resolve(WORKFLOWS, name), "utf8"));

  it("are all those of a push to main, by the same paths, and take the inputs it gives", async () => {
    for (const { workflow, inputs } of AFTER_MERGE) {
      const { on } = await read(workflow);
      assert.deepEqual(on.push.branches, ["main"], workflow);
      assert.deepEqual(pushPathsOf(workflow, workflowText(workflow)), on.push.paths ?? null);
      const known = Object.keys(on.workflow_dispatch?.inputs ?? {});
      for (const name of Object.keys(inputs(BEFORE))) assert.ok(known.includes(name), workflow);
    }
  });

  it("are refused when their paths are no plain list, never started for the wrong merge", () => {
    for (const paths of ["    paths: [a, b]\n", "    paths-ignore:\n      - a\n"])
      assert.throws(
        () => pushPathsOf("x.yml", `on:\n  push:\n    branches: [main]\n${paths}`),
        /main_follow_up_paths_unread: .* x\.yml /u,
      );
  });

  it("are all those that follow the end of a check of main, named by it", async () => {
    for (const { workflow } of AFTER_CHECK) {
      const { on, "run-name": name } = await read(workflow);
      assert.deepEqual(on.workflow_run.branches, ["main"], workflow);
      for (const input of ["run_id", "run_attempt"])
        assert.ok(input in on.workflow_dispatch.inputs);
      const format =
        /format\('( after run [^']+)', github\.event\.workflow_run\.id \|\| inputs\.run_id, github\.event\.workflow_run\.run_attempt \|\| inputs\.run_attempt\)/u.exec(
          name,
        );
      assert.equal(
        format[1].replace("{0}", "70").replace("{1}", "2"),
        followsTitle({ id: 70, run_attempt: 2 }),
      );
    }
  });

  it("leave none out", async () => {
    const pushed = [];
    const following = [];
    for (const file of await readdir(WORKFLOWS)) {
      const { on } = await read(file);
      if (on.push?.branches?.includes("main")) pushed.push(file);
      if (on.workflow_run?.branches?.includes("main")) following.push(file);
    }
    assert.deepEqual(pushed.toSorted(), AFTER_MERGE.map(({ workflow }) => workflow).toSorted());
    assert.deepEqual(following.toSorted(), AFTER_CHECK.map(({ workflow }) => workflow).toSorted());
  });

  it("name a hold and a merged ADE release apart from their other runs", async () => {
    assert.ok(
      (await read("code-quality-main-moved.yml"))["run-name"].includes(`'${HOLD_TITLE}{0}'`),
    );
    const release = await read("ade-release.yml");
    assert.ok(release["run-name"].startsWith("ADE release${{"));
    assert.ok(release["run-name"].endsWith("|| ' of main' }}"));
    assert.equal(MERGED_ADE_RELEASE_TITLE, "ADE release of main");
  });
});
