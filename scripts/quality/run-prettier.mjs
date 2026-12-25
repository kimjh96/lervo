import { execFile as execFileCallback } from "node:child_process";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs, promisify } from "node:util";

import * as prettier from "prettier";

import { readFormatIgnore } from "./lib/format-ignore.mjs";
import {
  frozenFormatListProblems,
  lervoLifecycleOwnedFormatPaths,
} from "./lib/format-ownership.mjs";
import { formatIgnoreOutsideFrozenList, frozenFormatPathsIn } from "./lib/frozen-format-list.mjs";

const execFile = promisify(execFileCallback);

async function repositoryFiles(repositoryRoot) {
  const result = await execFile(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: repositoryRoot, encoding: "buffer", maxBuffer: 16 * 1024 * 1024 },
  );
  return result.stdout.toString("utf8").split("\0").filter(Boolean).toSorted();
}

const runGit = async (repositoryRoot, args) =>
  (await execFile("git", args, { cwd: repositoryRoot, maxBuffer: 16 * 1024 * 1024 })).stdout;

/**
 * The given base (the pre-push check's, ADR-0704); else the merge base with main in CI; else HEAD
 * locally, where the change is what is staged.
 */
async function baseRevision(repositoryRoot, base) {
  if (base !== undefined) return base;
  if (process.env.CI === undefined) return "HEAD";
  return (await runGit(repositoryRoot, ["merge-base", "HEAD", "origin/main"])).trim();
}

/**
 * Changed since the base in CI or with `--base`; staged locally (migration.md "Prettier"). Both
 * sides of a rename count.
 */
async function changedPaths(repositoryRoot, base) {
  const args =
    process.env.CI === undefined && base === undefined
      ? ["diff", "--cached", "--name-only", "--no-renames"]
      : ["diff", "--name-only", "--no-renames", await baseRevision(repositoryRoot, base), "HEAD"];
  return (await runGit(repositoryRoot, args)).split("\n").filter(Boolean);
}

/**
 * The frozen list at that base, or null when the base has no block or no `.prettierignore`. A
 * base that cannot be read fails the check instead of reading as an empty list.
 */
async function baseFrozenPaths(repositoryRoot, base) {
  const revision = await baseRevision(repositoryRoot, base);
  const listed = await runGit(repositoryRoot, [
    "ls-tree",
    "--name-only",
    revision,
    "--",
    ".prettierignore",
  ]);
  if (listed.trim() === "") return null;
  return frozenFormatPathsIn(await runGit(repositoryRoot, ["show", `${revision}:.prettierignore`]));
}

/** A change to one of these can change how every file formats. */
const FORMAT_INPUTS = new Set([".prettierrc.json", "package.json", "pnpm-lock.yaml"]);

/**
 * The paths to format after a change since `base`: null for every file, when the format itself
 * changed; otherwise the changed paths and any path the frozen list stopped listing.
 */
async function formatScope(repositoryRoot, base, changed) {
  if (changed.some((path) => FORMAT_INPUTS.has(path))) return null;
  const only = new Set(changed);
  if (!only.has(".prettierignore")) return only;
  const before = await runGit(repositoryRoot, ["show", `${base}:.prettierignore`]);
  const after = await readFile(resolve(repositoryRoot, ".prettierignore"), "utf8");
  if (formatIgnoreOutsideFrozenList(before) !== formatIgnoreOutsideFrozenList(after)) return null;
  const kept = new Set(frozenFormatPathsIn(after) ?? []);
  for (const path of frozenFormatPathsIn(before) ?? []) if (!kept.has(path)) only.add(path);
  return only;
}

/** Every owned file, or with `only`, the owned files among those paths. */
async function formatTargets(repositoryRoot, only) {
  const lifecycleOwned = await lervoLifecycleOwnedFormatPaths(repositoryRoot);
  const ignored = await readFormatIgnore(repositoryRoot);
  const targets = [];
  for (const path of await repositoryFiles(repositoryRoot)) {
    if (lifecycleOwned.has(path) || (only !== null && !only.has(path)) || ignored(path)) continue;
    const absolute = resolve(repositoryRoot, path);
    const status = await lstat(absolute).catch(() => null);
    if (!status?.isFile()) continue;
    const { inferredParser } = await prettier.getFileInfo(absolute, { withNodeModules: true });
    if (inferredParser !== null) targets.push({ absolute, path });
  }
  return targets;
}

try {
  const parsed = parseArgs({
    args: process.argv.slice(2),
    strict: true,
    options: { check: { type: "boolean" }, write: { type: "boolean" }, base: { type: "string" } },
  });
  if (parsed.values.check === parsed.values.write)
    throw new Error("Choose exactly one of --check or --write.");
  const repositoryRoot = resolve(".");
  const { base } = parsed.values;
  // With a base, only the files changed since it are formatted, unless the format itself changed.
  const changedSinceBase = base === undefined ? null : await changedPaths(repositoryRoot, base);
  const only =
    changedSinceBase === null ? null : await formatScope(repositoryRoot, base, changedSinceBase);
  if (parsed.values.check) {
    const problems = await frozenFormatListProblems(
      repositoryRoot,
      () => changedSinceBase ?? changedPaths(repositoryRoot, base),
      () => baseFrozenPaths(repositoryRoot, base),
    );
    if (problems.length > 0) {
      process.stderr.write(
        `The Prettier frozen list is out of date (${problems.length}):\n${problems.map((line) => `  ${line}`).join("\n")}\n`,
      );
      process.exitCode = 1;
    }
  }
  const changed = [];
  for (const target of await formatTargets(repositoryRoot, only)) {
    const source = await readFile(target.absolute, "utf8");
    const options = (await prettier.resolveConfig(target.absolute)) ?? {};
    const formatted = await prettier.format(source, { ...options, filepath: target.absolute });
    if (formatted === source) continue;
    changed.push(target.path);
    if (parsed.values.write) await writeFile(target.absolute, formatted, "utf8");
  }
  if (parsed.values.check) {
    if (changed.length === 0) process.stdout.write("All Prettier-owned files are formatted.\n");
    else {
      process.stderr.write(
        `Prettier formatting differs in ${changed.length} owned file(s):\n${changed.map((path) => `  ${path}`).join("\n")}\n`,
      );
      process.exitCode = 1;
    }
  } else {
    process.stdout.write(`Formatted ${changed.length} Prettier-owned file(s).\n`);
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
