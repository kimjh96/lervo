// Marks each workspace package's build output as one the build makes again, with a cache directory
// tag (bford.info/cachedir). A finished conversation's worktree goes only when everything Git
// ignores in it is marked by the tool that made it (ADR-0700), and `dist/` is this repository's.
import { execFile } from "node:child_process";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const TAG =
  "Signature: 8a477f597d28d172789f06886806bc55\n" +
  "# This file is a cache directory tag created by the Lervo build.\n" +
  "# The build makes everything in this directory again.\n";

async function git(root, ...arguments_) {
  const { stdout } = await run("git", ["-C", root, ...arguments_], {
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

/** Whether Git ignores the directory and tracks nothing in it, so it is all the build's. */
async function buildOnly(root, path) {
  const ignored = await git(root, "check-ignore", "--quiet", "--", `${path}/`).then(
    () => true,
    () => false,
  );
  return ignored && (await git(root, "ls-files", "--", `${path}/`)) === "";
}

/** Tags the `dist/` beside each tracked `package.json`; returns the directories it tagged. */
export async function markBuildOutput(root) {
  const manifests = (await git(root, "ls-files", "-z", "--", "package.json", "**/package.json"))
    .split("\0")
    .filter((entry) => entry !== "");
  const tagged = [];
  for (const manifest of manifests) {
    const output = `${dirname(manifest) === "." ? "" : `${dirname(manifest)}/`}dist`;
    const directory = resolve(root, output);
    if (!(await isDirectory(directory)) || !(await buildOnly(root, output))) continue;
    const tag = resolve(directory, "CACHEDIR.TAG");
    if ((await readFile(tag, "utf8").catch(() => null)) === TAG) continue;
    await writeFile(tag, TAG);
    tagged.push(output);
  }
  return tagged;
}

if (process.argv[1] === import.meta.filename) {
  const tagged = await markBuildOutput(resolve(import.meta.dirname, "../.."));
  if (tagged.length > 0)
    process.stdout.write(`Marked ${tagged.length} build output directories.\n`);
}
