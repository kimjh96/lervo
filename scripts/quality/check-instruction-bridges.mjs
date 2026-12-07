import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

// An instruction bridge record binds the exact bytes of its canonical file (AGENTS.md) and its
// provider entry (CLAUDE.md). `lervo knowledge lint` fails a stale binding, but CI reaches it only in
// the distribution job, after the build; on 2026-12-06 four AGENTS.md changes each failed there
// first. This check compares the same hashes before a push and names the hash each record needs.
// The record's other fields stay with `lervo knowledge lint`.
const directory = ".lervo/knowledge/instruction-bridges";
// The limits lint's `readSafePublication` reads a record and a bound file with (lint-query.ts).
const RECORD_BYTES = 64 * 1024;
const BOUND_BYTES = 1024 * 1024;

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
      // A linked record is listed so that the read below refuses it, as lint does.
      const listed = entry.isFile() || entry.isSymbolicLink();
      return listed && entry.name.endsWith(".yaml") ? [child] : [];
    }),
  );
  return nested.flat();
}

/**
 * Reads a repository file as lint's `readSafePublication` accepts it: inside the repository, no
 * symbolic link anywhere on the way from the root, a regular file, and within `maximumBytes`. A
 * file lint would refuse is named here with the reason, so the two checks never disagree.
 */
async function readRegular(path, maximumBytes) {
  const within = relative(root, resolve(root, path));
  if (within === "" || within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within))
    return { reason: "is outside the repository" };
  const rootStats = await lstat(root);
  if (rootStats.isSymbolicLink() || !rootStats.isDirectory())
    return { reason: "is under a repository root that is a symbolic link" };
  const segments = within.split(sep);
  let current = root;
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment);
    let stats;
    try {
      stats = await lstat(current);
    } catch (error) {
      if (error?.code === "ENOENT") return { reason: "does not exist" };
      throw error;
    }
    if (stats.isSymbolicLink()) return { reason: "is or passes through a symbolic link" };
    const last = index === segments.length - 1;
    if (last ? !stats.isFile() : !stats.isDirectory()) return { reason: "is not a regular file" };
    if (last && stats.size > maximumBytes)
      return { reason: `is larger than ${maximumBytes} bytes` };
  }
  return { bytes: await readFile(current) };
}

async function problemsOf(path) {
  const name = relative(root, path);
  const read = await readRegular(name, RECORD_BYTES);
  if (read.reason) return [`${name}: the record ${read.reason}`];
  let record;
  try {
    record = parse(read.bytes.toString("utf8"));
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
    const file = await readRegular(bound.path, BOUND_BYTES);
    if (file.reason) {
      problems.push(`${name}: ${side}.path ${bound.path} ${file.reason}`);
      continue;
    }
    const hash = `sha256:${createHash("sha256").update(file.bytes).digest("hex")}`;
    if (hash !== bound.contentHash)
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
