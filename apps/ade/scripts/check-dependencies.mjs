// The check of the ADE's Rust dependencies (ADR-1216). What `deny.toml` allows of bans, licenses, and
// sources changes only with the repository. An advisory appears on any day, for a dependency nobody
// touched, so it fails a pull request only when that pull request changes the dependencies.
//
//   node scripts/check-dependencies.mjs [--unless-changed-since <commit>]
//
// With the commit, an advisory of dependencies that are the same there is a warning, and the step's
// output `advisories` says `open`, so that no later run takes this one for a full pass. A list that
// could not be read fails every run.
import { spawnSync } from "node:child_process";
import { appendFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ade = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** What decides which dependencies the ADE has and what is allowed of them. */
const DEPENDENCY_FILES = ["Cargo.lock", "deny.toml", ":(glob)**/Cargo.toml"];

/** What each failure to check means, and what to do about it. */
const FAILURES = {
  ade_advisories_unread:
    "cargo deny did not finish its check for security advisories, so nobody knows whether one is open. Run the job again; if the list still cannot be fetched, see whether github.com/rustsec/advisory-db answers.",
  ade_dependency_check_not_started:
    "cargo deny could not be started. Install it with `cargo install --locked cargo-deny`.",
  ade_dependency_base_unread:
    "Git could not compare the dependencies with those of the base commit. Fetch that commit, or leave out --unless-changed-since to let every advisory fail.",
};
const failure = (code, detail) => new Error(`${code}: ${FAILURES[code]}\n${detail}`);

/** How often the list of advisories is asked for before the check counts as unfinished. */
const ADVISORY_TRIES = 3;
/** Room for the answer, which draws every path to a dependency with an advisory. */
const ADVISORY_OUTPUT_BYTES = 64 * 1024 * 1024;

/**
 * Whether the check passes. `rulesPass()` answers for bans, licenses, and sources, `advisories()` is
 * what `readAdvisories` returns, and `changed()` whether the dependencies differ from those of the
 * base. Without a base every advisory fails.
 */
export function checkDependencies({ rulesPass, advisories, changed, letStand }) {
  if (!rulesPass()) return false;
  const open = advisories();
  if (open.length === 0) return true;
  process.stdout.write(`${open.join("\n")}\n`);
  if (!changed || changed()) return false;
  letStand();
  return true;
}

/**
 * The open advisories, one line each. `cargo deny` exits with the same code for an advisory and for
 * a list it could not fetch; only a check that reached its end writes a summary. Without one the
 * check is asked again, and then throws: not having looked is neither a pass nor an advisory.
 */
export function readAdvisories(ask = askAdvisories) {
  let last;
  for (let tries = 0; tries < ADVISORY_TRIES; tries += 1) {
    last = ask();
    const entries = readEntries(last.stderr ?? "");
    if (!entries.some(({ type }) => type === "summary")) continue;
    if (last.status === 0) return [];
    const errors = entries.filter(
      ({ type, fields }) => type === "diagnostic" && fields.severity === "error",
    );
    if (errors.length > 0) return errors.map(({ fields }) => describeAdvisory(fields));
  }
  throw failure("ade_advisories_unread", last.error?.message ?? last.stderr?.trim());
}

/** The entries of an answer, or none when it broke off inside a line. */
function readEntries(answer) {
  const lines = answer.split("\n").filter((line) => line.startsWith("{"));
  try {
    return lines.map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

function describeAdvisory({ advisory, code, labels, message }) {
  const where = labels?.map(({ span }) => span).join(", ");
  return `${advisory?.id ?? code}: ${message} (${where}) ${advisory?.url ?? ""}`.trim();
}

const askAdvisories = () =>
  spawnSync("cargo", ["deny", "--format", "json", "check", "advisories"], {
    cwd: ade,
    encoding: "utf8",
    maxBuffer: ADVISORY_OUTPUT_BYTES,
  });

function rulesPass() {
  const rules = ["bans", "licenses", "sources"];
  const { status, error } = spawnSync("cargo", ["deny", "check", ...rules], {
    cwd: ade,
    stdio: "inherit",
  });
  if (error) throw failure("ade_dependency_check_not_started", error.message);
  return status === 0;
}

/**
 * Whether a dependency file differs between the commits `base` and `HEAD`; an unreadable base throws.
 * The files of the checkout do not count: cargo rewrites `Cargo.lock` there while it reads it.
 */
export function dependenciesChanged(base, { cwd = ade } = {}) {
  const git = ["diff", "--quiet", "--end-of-options", base, "HEAD", "--", ...DEPENDENCY_FILES];
  const { status, stderr } = spawnSync("git", git, { cwd, encoding: "utf8" });
  if (status === 0 || status === 1) return status === 1;
  throw failure("ade_dependency_base_unread", `${base}: ${stderr?.trim()}`);
}

function letStand() {
  process.stdout.write(
    "::warning title=ade_advisories_open::The ADE's dependencies have an open advisory, listed above. This change touches none of them, so it may land. The daily audit, a release candidate, and the next run of main that checks the ADE itself fail on it: update the dependency, or record it in apps/ade/deny.toml.\n",
  );
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, "advisories=open\n");
}

// The real path: behind a linked folder the two differ, and the check would end without having run.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { "unless-changed-since": { type: "string" } } });
  const base = values["unless-changed-since"];
  const changed = base ? () => dependenciesChanged(base) : undefined;
  try {
    const passed = checkDependencies({ rulesPass, advisories: readAdvisories, changed, letStand });
    process.exitCode = passed ? 0 : 1;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
