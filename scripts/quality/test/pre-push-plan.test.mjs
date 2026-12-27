import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

import { afterEach, describe, it } from "vitest";

import { PRE_PUSH_LEDGER_LIMIT, recordPrePushRun } from "../lib/pre-push-ledger.mjs";
import { isBranchPush, parsePushedRefs, planPrePushChecks } from "../lib/pre-push-plan.mjs";

const ZERO = "0".repeat(40);
const A = "a".repeat(40);
const B = "b".repeat(40);

const DEFAULT_BRANCH = { remote: "origin", tracking: "refs/remotes/origin/main" };

const plan = (changedPaths, existing = () => true) =>
  planPrePushChecks({ base: A, head: B, changedPaths, existing, defaultBranch: DEFAULT_BRANCH });
const ids = (checks) => checks.map((check) => check.id);
const command = (checks, id) => checks.find((check) => check.id === id)?.command;

describe("the pushed refs Git names", () => {
  it("keeps every pushed ref and leaves deletions out", () => {
    const refs = parsePushedRefs(
      `refs/heads/x ${B} refs/heads/x ${A}\n(delete) ${ZERO} refs/heads/gone ${A}\nrefs/tags/v1 ${B} refs/tags/v1 ${ZERO}\n`,
    );
    assert.deepEqual(
      refs.map((ref) => [ref.remoteRef, isBranchPush(ref)]),
      [
        ["refs/heads/x", true],
        ["refs/tags/v1", false],
      ],
    );
  });

  it("refuses a line it cannot read rather than checking nothing", () => {
    assert.throws(() => parsePushedRefs("refs/heads/x\n"), /unreadable pre-push line/u);
  });
});

describe("the checks planned for a pushed branch", () => {
  it("lints only the changed source files that still exist, and checks types", () => {
    const checks = plan(
      ["apps/cli/src/a.ts", "apps/cli/src/gone.ts", "docs/x.md"],
      (path) => !path.endsWith("gone.ts"),
    );
    assert.deepEqual(command(checks, "eslint").slice(-2), ["--", "apps/cli/src/a.ts"]);
    assert.ok(ids(checks).includes("typecheck"));
  });

  it("skips lint and types for a Markdown-only change but keeps every other check", () => {
    assert.deepEqual(ids(plan(["docs/a.md", "README.md"])), [
      "commit-lint",
      "prettier",
      "code-convention",
      "repository-scripts",
      "architecture",
      "docs",
      "brand",
      "natural-language",
      "release-completion",
      "ade-release-intent",
    ]);
  });

  it("checks new wording only when core or CLI source changed", () => {
    assert.deepEqual(command(plan(["apps/cli/src/a.ts"]), "inline-wording").slice(1), [
      "scripts/quality/check-inline-wording.mjs",
      ...["--base", A, "--head", B],
    ]);
    assert.ok(!ids(plan(["apps/ade/src/a.tsx", "docs/a.md"])).includes("inline-wording"));
  });

  it("checks decision numbers only when a record that is still there changed", () => {
    const record = "docs/decisions/x/0002-alpha.md";
    assert.deepEqual(command(plan([record]), "decision-number").slice(2), [
      ...["--base", A, "--head", B],
      ...["--remote", "origin", "--default-branch", "refs/remotes/origin/main"],
    ]);
    assert.equal(
      command(
        plan([record], () => false),
        "decision-number",
      ),
      undefined,
    );
    assert.equal(command(plan(["docs/a.md"]), "decision-number"), undefined);
  });

  it("lints the whole repository when the lint inputs change", () => {
    for (const path of [
      "eslint.config.js",
      "eslint-suppressions.json",
      "package.json",
      "scripts/quality/lib/eslint-error-cause-rule.mjs",
      "packages/core/tsconfig.json",
      "tsconfig.base.json",
    ])
      assert.deepEqual(command(plan([path]), "eslint").slice(3, 4), ["."], path);
  });

  it("lints no commits for a branch with none beyond its base", () => {
    const checks = planPrePushChecks({ base: A, head: A, changedPaths: [], existing: () => true });
    assert.ok(!ids(checks).includes("commit-lint"));
    assert.ok(ids(checks).includes("release-completion"));
  });

  // pli_31c2f817: #1334's ADE intent carried an invalid relint ID, and only CI's ADE workflow ran the
  // check that refuses it.
  it("checks the ADE's release files when an intent, a version file, or the checker changes", () => {
    for (const path of [
      ".changes/ade/relint_d8d05a28f4c730d49c521f3b.yaml",
      ".changes/ade/current-release.md",
      "apps/ade/package.json",
      "apps/ade/Cargo.toml",
      "apps/ade/Cargo.lock",
      "apps/ade/src-tauri/Cargo.toml",
      "apps/ade/src-tauri/tauri.conf.json",
      "scripts/release/lib/ade-release.mjs",
      "scripts/release/lib/release-intent.mjs",
      "scripts/release/commands/check-ade-release.mjs",
    ])
      assert.deepEqual(
        command(
          plan([path], () => false),
          "ade-release",
        ),
        ["node", "scripts/release/commands/check-ade-release.mjs"],
        path,
      );
    for (const path of [
      "apps/ade/src/main.tsx",
      "apps/cli/package.json",
      ".changes/relint_1a9b75b864d97380132022db.yaml",
      "docs/apps/ade/Cargo.toml",
    ])
      assert.equal(command(plan([path]), "ade-release"), undefined, path);
  });

  // Bora on #1340: the checker imports five release modules, and a missing export in any of them
  // fails it on import. Follow its relative imports so a new one cannot fall outside the trigger.
  it("checks the ADE's release when any module the checker imports changes", async () => {
    const root = resolve(import.meta.dirname, "../../..");
    const modules = new Set();
    const follow = async (path) => {
      if (modules.has(path)) return;
      modules.add(path);
      const source = await readFile(resolve(root, path), "utf8");
      for (const [, specifier] of source.matchAll(/from "(\.{1,2}\/[^"]+)"/gu))
        await follow(relative(root, resolve(root, dirname(path), specifier)));
    };
    await follow("scripts/release/commands/check-ade-release.mjs");
    assert.ok(modules.size >= 6, [...modules].join(", "));
    const missed = [...modules].filter(
      (path) =>
        command(
          plan([path], () => false),
          "ade-release",
        ) === undefined,
    );
    assert.deepEqual(missed, []);
  });

  it("lints without ESLint's cache, whose verdict ignores the types a file imports", () => {
    // pli_17d60d2e: a cached result of the typed ADR-0608 rule outlived the change that altered it.
    for (const paths of [["eslint.config.js"], ["apps/cli/src/a.ts"]]) {
      const eslint = command(plan(paths), "eslint");
      assert.equal(
        eslint.some((argument) => argument.startsWith("--cache")),
        false,
        eslint.join(" "),
      );
    }
  });

  it("keeps the cache out of the lint scripts CI and agents run", async () => {
    // CI's `pnpm quality:check` runs `pnpm lint`; a cached verdict there would hide the same miss.
    const { scripts } = JSON.parse(
      await readFile(resolve(import.meta.dirname, "../../../package.json"), "utf8"),
    );
    const linting = Object.entries(scripts).filter(([, line]) => /\beslint\b/u.test(line));
    assert.deepEqual(
      linting.map(([name]) => name).filter((name) => name.startsWith("lint")),
      ["lint", "lint:fix"],
    );
    for (const [name, line] of linting) assert.doesNotMatch(line, /--cache\b/u, `${name}: ${line}`);
  });

  it("binds commit lint, formatting, and release completion to the branch's base", () => {
    const checks = plan(["scripts/a.mjs"]);
    assert.deepEqual(command(checks, "commit-lint").slice(-4), ["--from", A, "--to", B]);
    assert.deepEqual(command(checks, "prettier").slice(-2), ["--base", A]);
    assert.deepEqual(command(checks, "release-completion").slice(-2), ["--base", A]);
    assert.deepEqual(command(checks, "ade-release-intent").slice(-2), ["--base", A]);
  });
});

// pli_7d0e90c8: the completion instruction sent every agent through whole-repository lint and
// formatting, and with many agents at once the owner's Mac reached a load average of 35.
describe("the agents' completion instruction", () => {
  it("points at the pre-push check, whose cost follows the change, not the repository", async () => {
    const agents = await readFile(resolve(import.meta.dirname, "../../../AGENTS.md"), "utf8");
    assert.match(agents, /runs `node scripts\/quality\/pre-push-check\.mjs` on every push/u);
    assert.match(agents, /Do not run whole-repository `pnpm quality:check`/u);
    assert.doesNotMatch(agents, /changes, run `pnpm quality:check`/u);
    const checks = plan(["scripts/quality/ci-reuse.mjs", "AGENTS.md"]);
    assert.deepEqual(command(checks, "eslint")?.slice(-1), ["scripts/quality/ci-reuse.mjs"]);
  });

  it("leaves whole-repository checks to CI in every document that tells agents what to run", async () => {
    const read = (path) => readFile(resolve(import.meta.dirname, "../../..", path), "utf8");
    for (const path of [
      "docs/foundation/code-convention.md",
      "docs/architecture/repository-scripts.md",
      "docs/distribution/fleet-release-deployment.md",
      ".agents/skills/deploy-lervo-release/SKILL.md",
    ]) {
      const text = await read(path);
      assert.doesNotMatch(
        text,
        /Run `pnpm quality:check`|run the full (?:`pnpm test` )?suite/iu,
        path,
      );
      assert.match(text, /pre-push check/u, path);
    }
    for (const path of [
      ".github/PULL_REQUEST_TEMPLATE.md",
      "docs/foundation/pull-request-contract.md",
    ])
      assert.match(await read(path), /Code quality run passed `pnpm quality:check`/u, path);
  });
});

describe("the pre-push ledger", () => {
  const roots = [];
  afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true }))));

  it("keeps only the newest runs", async () => {
    const root = await mkdtemp(join(tmpdir(), "pre-push-ledger-"));
    roots.push(root);
    const path = join(root, "lervo", "pre-push-checks.jsonl");
    for (let run = 0; run < PRE_PUSH_LEDGER_LIMIT + 3; run++) await recordPrePushRun(path, { run });
    const lines = (await readFile(path, "utf8")).trim().split("\n");
    assert.equal(lines.length, PRE_PUSH_LEDGER_LIMIT);
    assert.deepEqual(JSON.parse(lines[0]), { run: 3 });
    assert.deepEqual(JSON.parse(lines.at(-1)), { run: PRE_PUSH_LEDGER_LIMIT + 2 });
  });
});
