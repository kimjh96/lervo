import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { gitPort, writeMainRed } from "../lib/main-red-marker.mjs";

const qualityDirectory = resolve(import.meta.dirname, "..");
let root;
let git;
const revisions = {};

/** Commits `files` on the checked out branch and answers the commit. */
async function commit(files, message = "fixture") {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), text);
  }
  git("add", "-A");
  git("commit", "--quiet", "-m", message);
  return git("rev-parse", "HEAD");
}

/** Checks out the merge of the pull request's head with `base`, as the workflow does. */
function merge(base, head = revisions.head) {
  git("checkout", "--quiet", "--detach", base);
  git("merge", "--quiet", "--no-ff", "-m", "merge", head);
}

const manifest = (name, dependencies = {}) =>
  JSON.stringify({ name, dependencies, version: "0.0.0" });

beforeAll(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-ci-plan-run-"));
  git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "--quiet", "--initial-branch", "main");
  git("config", "user.name", "CI Fixture");
  git("config", "user.email", "ci@lervo.invalid");
  git("config", "commit.gpgsign", "false");
  await mkdir(resolve(root, "scripts/quality"), { recursive: true });
  for (const path of ["ci-plan.mjs", "lib"])
    await cp(resolve(qualityDirectory, path), resolve(root, "scripts/quality", path), {
      recursive: true,
    });
  revisions.start = await commit({
    "package.json": manifest("fixture"),
    "packages/core/package.json": manifest("@lervo/core"),
    "packages/core/src/a.ts": "export const a = 1;\n\n\n\nexport const z = 1;\n",
    "apps/cli/package.json": manifest("@lervo/cli", { "@lervo/core": "workspace:*" }),
    "apps/cli/src/a.ts": "export {};\n",
    "packages/plugin/package.json": manifest("@lervo/plugin", { "@lervo/core": "workspace:*" }),
  });
  git("checkout", "--quiet", "-b", "feature");
  revisions.part = await commit({ "packages/core/src/part.ts": "export {};\n" });
  revisions.head = await commit({
    "packages/core/src/a.ts": "export const a = 2;\n\n\n\nexport const z = 1;\n",
  });
  git("checkout", "--quiet", "main");
  revisions.unrelated = await commit({ "apps/cli/src/a.ts": "export const other = 1;\n" });
  revisions.same = await commit({
    "packages/core/src/a.ts": "export const a = 1;\n\n\n\nexport const z = 2;\n",
  });
  git("checkout", "--quiet", "-b", "aside", revisions.start);
  revisions.aside = await commit({ "apps/cli/src/aside.ts": "export {};\n" });
  git("checkout", "--quiet", "-b", "absorbed", revisions.unrelated);
  git("merge", "--quiet", "--no-ff", "-m", "part", revisions.part);
  revisions.absorbed = git("rev-parse", "HEAD");
});
afterAll(() => rm(root, { recursive: true, force: true }));

/** Runs the plan step as the workflow does, with `passed` recorded by attempt 1. */
async function plan({
  attempt = 2,
  base,
  passed,
  status = 200,
  eventName = "pull_request",
  ref = "refs/pull/1/merge",
  headRef = "feature",
  passedPushes = [],
  artifacts = {},
  inputs,
}) {
  if (base) merge(base);
  const calls = [];
  const server = createServer((request, response) => {
    calls.push({ path: request.url, authorization: request.headers.authorization });
    response.writeHead(status, { "content-type": "application/json" });
    const url = new URL(request.url, "http://127.0.0.1");
    if (url.pathname.endsWith("/actions/artifacts")) {
      const source = artifacts[url.searchParams.get("name")];
      const listed = source ? [{ name: url.searchParams.get("name"), workflow_run: source }] : [];
      response.end(JSON.stringify({ artifacts: listed }));
      return;
    }
    const byId = Object.values(artifacts).find(({ id }) => url.pathname.endsWith(`/runs/${id}`));
    if (byId) {
      response.end(JSON.stringify(byId));
      return;
    }
    if (url.pathname.endsWith("/graphql")) {
      response.end(JSON.stringify({ data: { repository: { pullRequests: { nodes: [] } } } }));
      return;
    }
    if (request.url.includes("/workflows/")) {
      const workflow_runs = passedPushes.map((head_sha) => ({
        event: "push",
        head_branch: "main",
        head_repository: { full_name: "o/r" },
        status: "completed",
        conclusion: "success",
        head_sha,
      }));
      response.end(JSON.stringify({ workflow_runs }));
      return;
    }
    response.end(
      JSON.stringify({
        total_count: 1,
        jobs: [
          {
            name: "CI verification (lervo-ci-v1)",
            labels: ["ubuntu-24.04"],
            conclusion: passed ? "success" : "failure",
            steps: [{ name: `Passed on base: ${passed}`, conclusion: "success" }],
          },
        ],
      }),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const event = resolve(root, ".git/event.json");
    const output = resolve(root, ".git/output");
    await writeFile(
      event,
      JSON.stringify({
        before: revisions.start,
        after: git("rev-parse", "HEAD"),
        inputs,
        pull_request: {
          base: { sha: revisions.start },
          head: { sha: revisions.head, ref: headRef },
        },
      }),
    );
    await writeFile(output, "");
    const child = spawn(process.execPath, ["scripts/quality/ci-plan.mjs"], {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
        GITHUB_EVENT_NAME: eventName,
        GITHUB_EVENT_PATH: event,
        GITHUB_OUTPUT: output,
        GITHUB_REF: ref,
        GITHUB_REPOSITORY: "o/r",
        GITHUB_RUN_ATTEMPT: String(attempt),
        GITHUB_RUN_ID: "7",
        GH_TOKEN: "test-token",
      },
    });
    let text = "";
    child.stdout.on("data", (chunk) => (text += chunk));
    child.stderr.on("data", (chunk) => (text += chunk));
    const [code] = await once(child, "close");
    const lines = (await readFile(output, "utf8")).split("\n").filter(Boolean);
    const outputs = Object.fromEntries(
      lines.map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
    );
    return { code, text, calls, outputs };
  } finally {
    server.close();
  }
}
/** Marks `redCommit` as the red `main` whose failing file a pull request tested on it also runs. */
function markMainRed(redCommit) {
  const remote = resolve(root, ".git/remote.git");
  git("init", "--quiet", "--bare", remote);
  git("remote", "add", "origin", remote);
  writeMainRed(
    gitPort(root),
    {
      schemaVersion: 1,
      redCommit,
      lastRedCommit: redCommit,
      run: 7,
      attempt: 2,
      failedJobs: ["Tests (shard 2/6)"],
      failedFiles: ["apps/cli/test/red.test.ts"],
      selectFull: false,
      pullRequest: 1,
      revertPullRequest: null,
      cause: "combined",
      at: "2026-12-27T00:00:00.000Z",
    },
    null,
  );
}

const own = JSON.stringify(["apps/cli", "packages/core", "scripts/quality"]);
const all = JSON.stringify(["apps/cli", "packages/core", "packages/plugin", "scripts/quality"]);
const onlyQuality = JSON.stringify(["scripts/quality"]);

describe("how far the plan follows a change (ADR-1159)", () => {
  const first = (headRef) => plan({ attempt: 1, base: revisions.unrelated, headRef });

  it("leaves the dependents to the landing for a head that lands through one", async () => {
    const { outputs } = await first("remi/some-fix");
    expect(outputs).toMatchObject({
      testUnits: own,
      testSelectionReason: "changed_units",
      landingFollows: "true",
    });
  });

  it.each(["landing/7-abc", "lervo/release-cli", "lervo/main-guard/revert-7", ""])(
    "runs every dependent for the branch %j, which nothing verifies again",
    async (headRef) => {
      const { outputs } = await first(headRef);
      expect(outputs).toMatchObject({
        testUnits: all,
        testSelectionReason: "affected_units",
        landingFollows: "false",
      });
    },
  );
});

describe("where the plan asks for the distribution checks (ADR-1162)", () => {
  const first = (options) => plan({ attempt: 1, base: revisions.unrelated, ...options });

  it("leaves them to the landing for a head that lands through one", async () => {
    expect((await first({ headRef: "remi/some-fix" })).outputs.distribution).toBe("false");
  });

  it.each(["landing/7-abc", "lervo/release-cli", "lervo/main-guard/revert-7", ""])(
    "asks for them on the branch %j, whose own pass reaches main",
    async (headRef) => {
      expect((await first({ headRef })).outputs.distribution).toBe("true");
    },
  );
});

describe("the plan step of a landing's own check (ADR-1193)", () => {
  /** Dispatches Code quality on `branch`, whose checkout is the head joined on a newer main. */
  const dispatched = (branch) => {
    merge(revisions.unrelated);
    return plan({
      attempt: 1,
      eventName: "workflow_dispatch",
      ref: `refs/heads/${branch}`,
      inputs: { base_sha: revisions.unrelated },
    });
  };

  it("asks for what the pull request of the landing would ask for", async () => {
    const asPullRequest = await plan({
      attempt: 1,
      base: revisions.unrelated,
      headRef: "landing/7-abc",
    });
    const { code, text, outputs } = await dispatched("landing/7-abc");
    expect(code, text).toBe(0);
    // A pull request's checkout is GitHub's merge; a landing's is its branch, already on that main.
    const { commitHead, revision, ...asked } = asPullRequest.outputs;
    expect(commitHead).not.toBe(revision);
    const joined = git("rev-parse", "HEAD");
    expect(outputs).toEqual({ ...asked, commitHead: joined, revision: joined });
    expect(outputs).toMatchObject({
      baseRevision: revisions.unrelated,
      testUnits: all,
      testSelectionReason: "affected_units",
      distribution: "true",
      plannedEvent: "pull_request",
    });
  });

  it("verifies everything for a dispatch on any other branch", async () => {
    const { outputs } = await dispatched("lervo/release-cli");
    expect(outputs).toMatchObject({
      coverage: "full",
      testSelection: "full",
      plannedEvent: "workflow_dispatch",
    });
  });
});

describe("the plan step on a rerun (ADR-1035)", () => {
  it("verifies only what main changed since the pass", async () => {
    const { code, calls, outputs, text } = await plan({
      base: revisions.unrelated,
      passed: revisions.start,
    });
    expect(code, text).toBe(0);
    expect(outputs).toMatchObject({
      coverage: "full",
      baseRevision: revisions.unrelated,
      testSelection: "affected",
      testUnits: onlyQuality,
      testSelectionReason: "main_reach",
      passedBase: revisions.start,
      mainSincePass: "read",
    });
    expect(calls).toEqual([
      {
        path: "/repos/o/r/actions/runs/7/attempts/1/jobs?per_page=100",
        authorization: "Bearer test-token",
      },
    ]);
  });

  it("verifies the tests of a file both changed", async () => {
    const { outputs } = await plan({ base: revisions.same, passed: revisions.unrelated });
    expect(outputs).toMatchObject({ testUnits: own, testSelectionReason: "main_reach" });
  });

  it("asks nothing on a first attempt or outside a pull request", async () => {
    const first = await plan({ attempt: 1, base: revisions.unrelated, passed: revisions.start });
    expect(first.outputs).toMatchObject({
      testUnits: own,
      testSelectionReason: "changed_units",
      passedBase: "",
      mainSincePass: "no_earlier_pass",
    });
    git("checkout", "--quiet", "--detach", revisions.unrelated);
    const push = await plan({ eventName: "push", passed: revisions.start });
    expect(push.outputs).toMatchObject({ testSelection: "full", mainSincePass: "no_earlier_pass" });
    expect([...first.calls, ...push.calls]).toEqual([]);
  });

  it("verifies the whole selection when no attempt passed or the pass cannot be read", async () => {
    const none = await plan({ base: revisions.unrelated, passed: null });
    expect(none.outputs).toMatchObject({ testUnits: own, mainSincePass: "no_earlier_pass" });
    expect(none.text).not.toContain("::notice::");
    // A run that started before the definition gave this step a token is refused.
    const refused = await plan({
      base: revisions.unrelated,
      passed: revisions.start,
      status: 401,
    });
    expect(refused.code).toBe(0);
    expect(refused.outputs).toMatchObject({ testUnits: own, mainSincePass: "no_earlier_pass" });
    expect(refused.text).toContain("::notice::ci_passed_base_unread: github_call_failed: HTTP 401");
  });

  it.each([
    ["the pass was on this same main", "unrelated", "unrelated", "same_base"],
    ["the pass was not on main", "same", "aside", "passed_base_not_on_main"],
    ["main holds some of the head's own commits", "absorbed", "unrelated", "merge_base_moved"],
    ["the passed base is not in the checkout", "unrelated", null, "main_changes_unread"],
  ])("verifies the whole selection when %s", async (_title, base, passed, mainSincePass) => {
    const { outputs, text } = await plan({
      base: revisions[base],
      passed: passed === null ? "f".repeat(40) : revisions[passed],
    });
    expect(outputs.mainSincePass, text).toBe(mainSincePass);
    expect(outputs).toMatchObject({ testUnits: own, testSelectionReason: "changed_units" });
  });

  it("verifies the whole selection when the checkout is not the head's merge", async () => {
    git("checkout", "--quiet", "--detach", revisions.head);
    const { outputs } = await plan({ passed: revisions.start });
    expect(outputs).toMatchObject({ testUnits: own, mainSincePass: "base_unknown" });
  });

  it("still runs what failed on a red main after narrowing", async () => {
    markMainRed(revisions.unrelated);
    try {
      const { outputs } = await plan({ base: revisions.unrelated, passed: revisions.start });
      expect(outputs.mainSincePass).toBe("read");
      expect(JSON.parse(outputs.testUnits)).toEqual([
        "apps/cli/test/red.test.ts",
        "scripts/quality",
      ]);
    } finally {
      git("remote", "remove", "origin");
    }
  });
});

describe("the plan step on a push to main (ADR-1044)", () => {
  const push = (options) => {
    git("checkout", "--quiet", "--detach", revisions.same);
    return plan({ attempt: 1, eventName: "push", ref: "refs/heads/main", ...options });
  };

  it("plans from the newest passed commit below the push", async () => {
    // `aside` passed too, but it is no commit of this push.
    const { code, text, calls, outputs } = await push({
      passedPushes: [revisions.aside, revisions.unrelated, revisions.start],
    });
    expect(code, text).toBe(0);
    expect(outputs).toMatchObject({ baseRevision: revisions.unrelated, changedPathCount: "1" });
    expect(text).not.toContain("::notice::");
    // One read finds the earlier pass, one the newest whole run of main (ADR-1187), and one the
    // earlier runs that still test it (ADR-1183, step 3).
    expect(calls).toHaveLength(3);
  });

  it("names why it verifies everything when no earlier pass is known", async () => {
    const none = await push({ passedPushes: [revisions.aside] });
    expect(none.text).toContain("::notice::ci_main_pass_not_found: ");
    const unread = await push({ status: 403 });
    expect(unread.text).toContain("::notice::ci_main_pass_unread: ");
    for (const { code, outputs } of [none, unread]) {
      expect(code).toBe(0);
      expect(outputs).toMatchObject({ coverage: "full", testSelection: "full" });
    }
  });

  it("runs nothing again for the tree its landing verified (ADR-1187)", async () => {
    git("checkout", "--quiet", "--detach", revisions.same);
    const tree = git("rev-parse", "HEAD^{tree}");
    const run = {
      path: ".github/workflows/code-quality.yml",
      status: "completed",
      conclusion: "success",
      repository: { full_name: "o/r" },
      head_repository: { full_name: "o/r" },
      repository_id: 1,
      head_repository_id: 1,
      created_at: new Date().toISOString(),
    };
    const landing = { ...run, id: 41, event: "workflow_dispatch", head_branch: "landing/1-a" };
    const whole = { ...run, id: 42, event: "push", head_branch: "main" };
    const known = { [`lervo-ci-landing-${tree}`]: landing, "lervo-ci-main-whole": whole };
    const main = { headRef: "", passedPushes: [revisions.unrelated] };
    const { outputs } = await push({ ...main, artifacts: known });
    expect(outputs).toMatchObject({
      coverage: "landed",
      landedRun: "41",
      testSelection: "none",
      recordFunctions: "false",
      distribution: "false",
      ade: "false",
    });
    const due = await push({
      ...main,
      artifacts: { ...known, "lervo-ci-main-whole": { ...whole, created_at: "2026-01-01" } },
    });
    expect(due.outputs).toMatchObject({
      coverage: "full",
      landedRun: "",
      mainRunReason: "whole_run_due",
      testSelection: "full",
      recordFunctions: "true",
      distribution: "true",
    });
    expect((await push({ ...main, artifacts: known, attempt: 2 })).outputs).toMatchObject({
      coverage: "full",
      mainRunReason: "rerun",
    });
  });

  it("asks for the distribution checks (ADR-1162)", async () => {
    const { outputs } = await push({ headRef: "", passedPushes: [revisions.unrelated] });
    expect(outputs.distribution).toBe("true");
  });

  it("asks nothing for a push to another branch", async () => {
    expect((await push({ ref: "refs/heads/other" })).calls).toEqual([]);
  });
});
