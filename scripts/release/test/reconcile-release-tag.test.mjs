import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

const scriptPath = resolve(import.meta.dirname, "../lib/reconcile-release-tag.sh");
const roots = [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

// Stubs record every call; the tag plan prints PLAN_JSON and exits 1 when it is blocked.
const stub = (name, body) => `#!/usr/bin/env bash\necho "${name} $*" >>"$CALLS"\n${body}\n`;
async function run(plan) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-reconcile-tag-"));
  roots.push(root);
  const bin = resolve(root, "bin");
  await mkdir(bin);
  const stubs = {
    node: `case "$1" in *tag-cli-release.mjs) printf '%s\\n' "$PLAN_JSON"; [ "$PLAN_EXIT" = 0 ];; esac`,
    pnpm: "",
    git: "",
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
      PLAN_JSON: JSON.stringify(plan),
      PLAN_EXIT: plan.status === "blocked" ? "1" : "0",
      GITHUB_REPOSITORY: "owner/repo",
      RELEASE_SOURCE_SHA: "a".repeat(40),
    },
  });
  return { ...result, calls: await readFile(calls, "utf8") };
}

describe("release tag reconciliation", () => {
  it("fails visibly with the blockers when the tag plan is blocked", async () => {
    const result = await run({
      status: "blocked",
      tag: "v0.2.0",
      blockers: ["release_notes_version_missing"],
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(
      /Release tag v0\.2\.0: blocked \(release_notes_version_missing\)/u,
    );
    expect(result.calls).not.toMatch(/^pnpm release:tag/mu);
    expect(result.calls).not.toMatch(/^gh workflow run/mu);
  });

  it("fails when the plan cannot be read", async () => {
    const result = await run({ status: "unexpected" });
    expect(result.status).toBe(1);
    expect(result.calls).not.toMatch(/^gh workflow run/mu);
  });

  it("passes without tagging or dispatching when an earlier revision holds the exact tag", async () => {
    const result = await run({ status: "released", tag: "v0.2.0", blockers: [] });
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/already names an earlier main revision/u);
    expect(result.calls).not.toMatch(/^pnpm release:tag/mu);
    expect(result.calls).not.toMatch(/^gh /mu);
  });

  it("tags, pushes, and dispatches the matrix for a ready plan", async () => {
    const result = await run({ status: "ready", tag: "v0.2.0", planId: "reltag_x", blockers: [] });
    expect(result.status).toBe(0);
    expect(result.calls).toMatch(/^pnpm release:tag --apply --approval reltag_x --json$/mu);
    expect(result.calls).toMatch(/^git push origin v0\.2\.0$/mu);
    expect(result.calls).toMatch(/^gh workflow run cli-release-matrix\.yml --ref v0\.2\.0$/mu);
  });
});
