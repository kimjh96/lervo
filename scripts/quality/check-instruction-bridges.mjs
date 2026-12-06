import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

// An instruction bridge record binds the exact bytes of its canonical file (AGENTS.md) and its
// provider entry (CLAUDE.md). `lervo knowledge lint` fails a stale binding, but CI reaches it only in
// the distribution job, after the build; on 2026-12-06 four AGENTS.md changes each failed there
// first. This check compares the same hashes before a push and names the hash each record needs.
// The record's other fields stay with `lervo knowledge lint`.
const directory = ".lervo/knowledge/instruction-bridges";

const root = resolve(process.argv[2] ?? resolve(dirname(fileURLToPath(import.meta.url)), "../.."));

async function recordPaths(path) {
  let entries;
  try {
    entries = await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  const nested = await Promise.all(
    entries.map((entry) => {
      const child = join(path, entry.name);
      if (entry.isDirectory()) return recordPaths(child);
      return entry.isFile() && entry.name.endsWith(".yaml") ? [child] : [];
    }),
  );
  return nested.flat();
}

async function currentHash(path) {
  try {
    return `sha256:${createHash("sha256")
      .update(await readFile(resolve(root, path)))
      .digest("hex")}`;
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

async function problemsOf(path) {
  const name = relative(root, path);
  let record;
  try {
    record = parse(await readFile(path, "utf8"));
  } catch {
    return [`${name}: not YAML`];
  }
  const problems = [];
  for (const side of ["canonical", "target"]) {
    const bound = record?.[side];
    if (typeof bound?.path !== "string" || typeof bound?.contentHash !== "string") {
      problems.push(`${name}: ${side}.path or ${side}.contentHash is missing`);
      continue;
    }
    const within = relative(root, resolve(root, bound.path));
    if (within === "" || within.startsWith("..") || resolve(within) === within) {
      problems.push(`${name}: ${side}.path ${bound.path} is outside the repository`);
      continue;
    }
    const hash = await currentHash(bound.path);
    if (hash === null) problems.push(`${name}: ${side}.path ${bound.path} does not exist`);
    else if (hash !== bound.contentHash)
      problems.push(
        `${name}: ${bound.path} changed; if the bridge still holds, set ${side}.contentHash to ${hash}`,
      );
  }
  return problems;
}

const paths = (await recordPaths(resolve(root, directory))).sort();
const problems = (await Promise.all(paths.map(problemsOf))).flat();
if (problems.length > 0) {
  process.stderr.write(
    `Instruction bridge bindings are stale (${problems.length}):\n${problems.map((line) => `  - ${line}`).join("\n")}\n`,
  );
  process.exitCode = 1;
} else {
  process.stdout.write(
    `Instruction bridge bindings match (${paths.length} ${paths.length === 1 ? "record" : "records"}).\n`,
  );
}
