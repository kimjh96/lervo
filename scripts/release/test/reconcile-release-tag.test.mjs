import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

const scriptPath = resolve(import.meta.dirname, "../lib/reconcile-release-tag.sh");
const source = "a".repeat(40);
const preparation = "p".repeat(40);
const older = "o".repeat(40);
// The pinned candidate's head: the bot's preparation is its tip, and its review approved it.
const head = "e".repeat(40);
const prepared = (sha, author = "lervo-release[bot]") =>
  `${sha}\x1f${author}\x1fchore(cli): prepare release`;
const roots = [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

// Stubs record every call. Git answers the preparation lookup, the version, and the remote tag;
// the admission exits ADMIT_EXIT; the tag plan prints PLAN_JSON and exits 1 when it is blocked.
const stub = (name, body) => `#!/usr/bin/env bash\necho "${name} $*" >>"$CALLS"\n${body}\n`;
async function run({
  plan = { status: "ready", planId: "reltag_x" },
  lines = [prepared(preparation)],
  tags = "",
  admit = 0,
  pinned,
  approved = head,
  pullHead = head,
}) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-reconcile-tag-"));
  roots.push(root);
  const bin = resolve(root, "bin");
  await mkdir(bin);
  const stubs = {
    node: `case "$1" in
  *check-release-ci.mjs) echo "admission $RELEASE_SOURCE_SHA run=[$RELEASE_CI_RUN_ID]" >>"$CALLS"; echo "pinned [\${RELEASE_PINNED_PULL_REQUEST:-}] head [\${RELEASE_PINNED_HEAD:-}]" >>"$CALLS"; exit "$ADMIT_EXIT";;
  *tag-cli-release.mjs) printf '%s\\n' "$PLAN_JSON"; [ "$PLAN_EXIT" = 0 ];;
esac`,
    pnpm: "",
    git: `case "$1" in
  log) [ -n "$PREP_LINES" ] && printf '%s\\n' "$PREP_LINES";;
  show) case "$2" in "$OLDER":*) printf '{"version":"0.1.0"}\\n';; *) printf '{"version":"0.2.0"}\\n';; esac;;
  ls-remote) [ -n "$TAGS" ] && printf '%b' "$TAGS";;
  rev-parse) [ "$2" = FETCH_HEAD ] && printf '%s\\n' "$PR_HEAD";;
esac
exit 0`,
    gh: `case "$1" in api) printf '{"workflow_runs":[]}';; esac`,
  };
  for (const [name, body] of Object.entries(stubs)) {
    await writeFile(resolve(bin, name), stub(name, body));
    await chmod(resolve(bin, name), 0o755);
  }
  const calls = resolve(root, "calls.txt");
  await writeFile(calls, "");
  const result = spawnSync("bash", [scriptPath], {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      CALLS: calls,
      PLAN_JSON: JSON.stringify({ tag: "v0.2.0", blockers: [], ...plan }),
      PLAN_EXIT: plan.status === "blocked" ? "1" : "0",
      PREP_LINES: lines.join("\n"),
      OLDER: older,
      TAGS: tags,
      ADMIT_EXIT: String(admit),
      GITHUB_REPOSITORY: "owner/repo",
      RELEASE_SOURCE_SHA: source,
      RELEASE_CI_RUN_ID: "7",
      PR_HEAD: pullHead,
      ...(pinned === undefined
        ? {}
        : { RELEASE_PINNED_PULL_REQUEST: pinned, RELEASE_PINNED_HEAD: approved }),
    },
  });
  return { ...result, calls: await readFile(calls, "utf8") };
}

describe("release tag reconciliation", () => {
  it("tags an untagged release at its preparation commit after admitting that commit", async () => {
    const result = await run({});
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toMatch(
      new RegExp(
        `^git log --max-count=8 --fixed-strings .* ${source} -- apps/cli/package\\.json$`,
        "mu",
      ),
    );
    // The admission reads the preparation's own dispatched run, not the source's run.
    expect(result.calls).toMatch(new RegExp(`^admission ${preparation} run=\\[\\]$`, "mu"));
    expect(result.calls).toMatch(
      /^node scripts\/release\/commands\/check-release-ci\.mjs --full --prepared$/mu,
    );
    expect(result.calls).toMatch(new RegExp(`^git switch --quiet -C main ${preparation}$`, "mu"));
    expect(result.calls).toMatch(/^pnpm release:tag --apply --approval reltag_x --json$/mu);
    expect(result.calls).toMatch(/^git push origin v0\.2\.0$/mu);
    expect(result.calls).toMatch(/^gh workflow run cli-release-matrix\.yml --ref v0\.2\.0$/mu);
    // Main returns to the source for the steps after this one.
    expect(result.calls.trimEnd().split("\n").at(-1)).toBe(`git switch --quiet -C main ${source}`);
    const order = ["admission", "git switch --quiet -C main p", "pnpm release:tag", "git push"];
    const positions = order.map((call) => result.calls.indexOf(call));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it("tags the approved head of a pinned release pull request before it merges", async () => {
    const result = await run({ pinned: "1416", lines: [prepared(head)] });
    expect(result.status, result.stderr).toBe(0);
    // The source is the pull request's head, fetched by its number; main does not contain it yet.
    expect(result.calls).toMatch(/^git fetch --quiet --no-tags origin refs\/pull\/1416\/head$/mu);
    expect(result.calls).toMatch(
      new RegExp(
        `^git log --max-count=8 --fixed-strings .* ${head} -- apps/cli/package\\.json$`,
        "mu",
      ),
    );
    // Admission reads the preparation's own run and accepts only the head the review approved.
    expect(result.calls).toMatch(new RegExp(`^admission ${head} run=\\[\\]$`, "mu"));
    expect(result.calls).toMatch(new RegExp(`^pinned \\[1416\\] head \\[${head}\\]$`, "mu"));
    expect(result.calls).toMatch(/^git push origin v0\.2\.0$/mu);
    // Main returns to the run's own source, not to the pull request's head.
    expect(result.calls.trimEnd().split("\n").at(-1)).toBe(`git switch --quiet -C main ${source}`);
  });

  it("refuses a pinned value that is not a pull request number before any effect", async () => {
    for (const pinned of ["0", "abc", "1;true", "12345678901"]) {
      const result = await run({ pinned });
      expect(result.status).toBe(1);
      expect(result.stdout).toMatch(/is not a pull request number/u);
      expect(result.calls).not.toMatch(/^git |^admission|^pnpm |^gh /mu);
    }
  });

  it("refuses a dispatch that names no exact approved head before any fetch", async () => {
    for (const approved of ["", "abc", "E".repeat(40), `${head};true`, "e".repeat(41)]) {
      const result = await run({ pinned: "1416", approved, lines: [prepared(head)] });
      expect(result.status).toBe(1);
      expect(result.stdout).toMatch(/is not a full commit SHA; dispatch with -f head=/u);
      expect(result.calls).not.toMatch(/^git |^admission|^pnpm |^gh /mu);
    }
  });

  it("tags nothing when the pull request moved after its review approved a head", async () => {
    const moved = "f".repeat(40);
    const result = await run({ pinned: "1416", pullHead: moved, lines: [prepared(moved)] });
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(
      new RegExp(`#1416 is at ${moved}, not the approved head ${head}; nothing is tagged`, "u"),
    );
    expect(result.calls).not.toMatch(/^git log|^admission|^pnpm |^git push|^gh /mu);
  });

  it("tags nothing when the approved head is not the bot's preparation itself", async () => {
    // A commit on top of the preparation would publish bytes that no preparation run verified.
    const result = await run({ pinned: "1416", lines: [prepared(preparation)] });
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(
      new RegExp(`approved head ${head} is not the bot's preparation ${preparation}`, "u"),
    );
    expect(result.calls).not.toMatch(/^admission|^pnpm |^git push|^gh /mu);
  });

  it("fails visibly when a pinned candidate's version was already tagged elsewhere", async () => {
    // A candidate sent back after its tag: main still names the version before it, and the tag
    // names the earlier preparation. Passing here would leave the new candidate untagged forever.
    const tags = `${preparation}\\trefs/tags/v0.2.0\\n`;
    const result = await run({ pinned: "1416", tags, lines: [prepared(head)] });
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(
      new RegExp(
        `v0\\.2\\.0 already names ${preparation}, so pull request #1416 cannot be tagged`,
        "u",
      ),
    );
    expect(result.calls).not.toMatch(/^admission|^pnpm |^git push|^gh /mu);
  });

  it("names the pinned pull request when it carries no preparation of its version", async () => {
    const result = await run({ pinned: "1416", lines: [] });
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(
      /no lervo-release\[bot\] preparation in pull request #1416 sets version 0\.2\.0/u,
    );
  });

  it("tags the bot's preparation of the version even when the notes changed after it", async () => {
    // A later edit by someone else, or the bot's preparation of an older version, is not it.
    const result = await run({
      lines: [prepared("h".repeat(40), "someone"), prepared(older), prepared(preparation)],
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toMatch(new RegExp(`^admission ${preparation} run=\\[\\]$`, "mu"));
    expect(result.calls).toMatch(new RegExp(`^git switch --quiet -C main ${preparation}$`, "mu"));
  });

  it("fails visibly when no preparation sets an untagged version", async () => {
    for (const lines of [[], [prepared(older)], [prepared(preparation, "someone")]]) {
      const result = await run({ lines });
      expect(result.status).toBe(1);
      expect(result.stdout).toMatch(
        /no lervo-release\[bot\] preparation on main sets version 0\.2\.0/u,
      );
      expect(result.calls).not.toMatch(/^admission|^pnpm release:tag|^gh /mu);
    }
  });

  it("tags nothing when the version's tag names another commit", async () => {
    const tags = `${"b".repeat(40)}\\trefs/tags/v0.2.0\\n${"c".repeat(40)}\\trefs/tags/v0.2.0^{}\\n`;
    const result = await run({ tags });
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(new RegExp(`already names ${"c".repeat(40)}`, "u"));
    expect(result.calls).not.toMatch(/^admission|^pnpm |^gh /mu);
  });

  it("only restarts a missing matrix when the preparation already carries its tag", async () => {
    const tags = `${"b".repeat(40)}\\trefs/tags/v0.2.0\\n${preparation}\\trefs/tags/v0.2.0^{}\\n`;
    const result = await run({ tags });
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).not.toMatch(/^admission|^pnpm |^git switch/mu);
    expect(result.calls).toMatch(/^gh workflow run cli-release-matrix\.yml --ref v0\.2\.0$/mu);
  });

  it("stops before any effect when the preparation's run does not admit it", async () => {
    const result = await run({ admit: 1 });
    expect(result.status).toBe(1);
    expect(result.calls).not.toMatch(/^git switch|^pnpm release:tag|^git push|^gh /mu);
  });

  it("fails visibly with the blockers when the tag plan is blocked or unreadable", async () => {
    const blocked = await run({
      plan: { status: "blocked", blockers: ["release_notes_version_missing"] },
    });
    expect(blocked.status).toBe(1);
    expect(blocked.stdout).toMatch(
      /Release tag v0\.2\.0: blocked \(release_notes_version_missing\)/u,
    );
    expect(blocked.calls).not.toMatch(/^pnpm release:tag|^gh workflow run/mu);
    const unreadable = await run({ plan: { status: "unexpected" } });
    expect(unreadable.status).toBe(1);
    expect(unreadable.calls).not.toMatch(/^gh workflow run/mu);
  });
});
