// Marks a workspace package's build output as one the build makes again, with a cache directory tag
// (bford.info/cachedir). Each package's `build` runs it last, so a build that empties `dist/` first,
// as Vite does, still leaves it marked. A finished conversation's worktree goes only when everything
// Git ignores in it is marked by the tool that made it (ADR-0700, ADR-0703).
import { execFile } from "node:child_process";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const TAG =
  "Signature: 8a477f597d28d172789f06886806bc55\n" +
  "# This file is a cache directory tag created by the Lervo build.\n" +
  "# The build makes everything in this directory again.\n";

async function git(directory, ...arguments_) {
  const { stdout } = await run("git", ["-C", directory, ...arguments_], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

async function isDirectory(path) {
  return lstat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );
}

/** Whether Git ignores `dist/` of the package and tracks nothing in it, so it is all the build's. */
async function buildOnly(directory) {
  const ignored = await git(directory, "check-ignore", "--quiet", "--", "dist/").then(
    () => true,
    () => false,
  );
  return ignored && (await git(directory, "ls-files", "--", "dist/")) === "";
}

/** Tags the package's `dist/`; returns whether it wrote the tag. */
export async function markPackageOutput(directory) {
  const output = resolve(directory, "dist");
  if (!(await isDirectory(output)) || !(await buildOnly(directory))) return false;
  const tag = resolve(output, "CACHEDIR.TAG");
  if ((await readFile(tag, "utf8").catch(() => null)) === TAG) return false;
  await writeFile(tag, TAG);
  return true;
}

if (process.argv[1] === import.meta.filename)
  await markPackageOutput(resolve(process.argv[2] ?? "."));
