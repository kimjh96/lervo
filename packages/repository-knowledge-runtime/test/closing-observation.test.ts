import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  CHANGED_SINCE_HEAD_ARGUMENTS,
  CLOSING_OBSERVATION_ARGUMENTS,
  readClosingObservation,
} from "../src/closing-observation.js";
import {
  captureConvergenceChangedPaths,
  captureConvergenceSources,
} from "../src/source-capture.js";

const roots: string[] = [];
const IDENTITY = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];

function git(root: string, ...args: string[]): string {
  return execFileSync("git", ["-C", root, ...IDENTITY, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
}

function emptyRepository(): string {
  const root = mkdtempSync(resolve(tmpdir(), "lervo-closing-observation-"));
  roots.push(root);
  git(root, "init", "-q", "-b", "main");
  return root;
}

function repository(): string {
  const root = emptyRepository();
  for (const name of ["a.md", "b.md", "with space é.md"])
    writeFileSync(resolve(root, name), `${name}\n`);
  writeFileSync(resolve(root, ".gitignore"), "ignored/\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "first");
  return root;
}

/** What the separate commands answer; the capture used to start one process for each. */
function readApart(root: string): string[] {
  return [
    git(root, ...CHANGED_SINCE_HEAD_ARGUMENTS),
    git(root, "ls-files", "--others", "--exclude-standard", "-z"),
  ]
    .flatMap((output) => output.split("\0"))
    .filter((path) => path.length > 0)
    .sort();
}

const observe = (root: string) =>
  readClosingObservation(git(root, ...CLOSING_OBSERVATION_ARGUMENTS));

function submodule(root: string): string {
  const library = repository();
  git(root, "-c", "protocol.file.allow=always", "submodule", "add", "-q", library, "library");
  git(root, "commit", "-qm", "library");
  return resolve(root, "library");
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Commits `a.md` under an attribute, then writes bytes Git would store as the committed ones. */
const storedTheSame =
  (attribute: string, committed: string, written: string) =>
  (root: string): void => {
    writeFileSync(resolve(root, ".gitattributes"), `*.md ${attribute}\n`);
    writeFileSync(resolve(root, "a.md"), committed);
    git(root, "add", "-A");
    git(root, "commit", "-qm", "attribute");
    writeFileSync(resolve(root, "a.md"), written);
  };

/** Each state, and whether the one status decides it or leaves it to a comparison with HEAD. */
const STATES: [string, "status" | "diff", (root: string) => void, string[]][] = [
  ["nothing changed", "status", () => undefined, []],
  ["an edit", "diff", (r) => writeFileSync(resolve(r, "a.md"), "x"), ["a.md"]],
  [
    "a staged edit of a name with a space",
    "status",
    (r) => {
      writeFileSync(resolve(r, "with space é.md"), "x");
      git(r, "add", "-A");
    },
    ["with space é.md"],
  ],
  [
    "a rename",
    "status",
    (r) => {
      git(r, "mv", "a.md", "c.md");
    },
    ["c.md"],
  ],
  ["a deletion", "status", (r) => unlinkSync(resolve(r, "a.md")), []],
  [
    "a file that left only the index",
    "status",
    (r) => {
      git(r, "rm", "-q", "--cached", "a.md");
    },
    ["a.md"],
  ],
  ["a mode change", "diff", (r) => chmodSync(resolve(r, "a.md"), 0o755), ["a.md"]],
  [
    "a file that became a link",
    "status",
    (r) => {
      unlinkSync(resolve(r, "a.md"));
      symlinkSync("b.md", resolve(r, "a.md"));
    },
    ["a.md"],
  ],
  [
    "untracked and ignored files",
    "status",
    (r) => {
      for (const folder of ["new/deep", "ignored"]) {
        mkdirSync(resolve(r, folder), { recursive: true });
        writeFileSync(resolve(r, folder, "n.md"), "n");
      }
    },
    ["new/deep/n.md"],
  ],
  [
    "a nested repository",
    "status",
    (r) => {
      renameSync(repository(), resolve(r, "nested"));
    },
    ["nested/"],
  ],
  [
    "a staged edit taken back in the working tree",
    "diff",
    (r) => {
      writeFileSync(resolve(r, "a.md"), "x");
      git(r, "add", "-A");
      writeFileSync(resolve(r, "a.md"), "a.md\n");
    },
    [],
  ],
  [
    "a staged edit edited again",
    "diff",
    (r) => {
      writeFileSync(resolve(r, "a.md"), "x");
      git(r, "add", "-A");
      writeFileSync(resolve(r, "a.md"), "y");
    },
    ["a.md"],
  ],
  [
    "other line ends under an eol attribute",
    "diff",
    storedTheSame("text eol=lf", "one\ntwo\n", "one\r\ntwo\r\n"),
    [],
  ],
  [
    "other line ends under automatic text",
    "diff",
    storedTheSame("text=auto", "one\ntwo\n", "one\r\ntwo\r\n"),
    [],
  ],
  ["an expanded ident", "diff", storedTheSame("ident", "$Id$\n", `$Id: ${"0".repeat(40)} $\n`), []],
  [
    "an intent to add",
    "diff",
    (r) => {
      writeFileSync(resolve(r, "n.md"), "n");
      git(r, "add", "-N", "n.md");
    },
    ["n.md"],
  ],
  [
    "a merge conflict",
    "diff",
    (r) => {
      git(r, "switch", "-qc", "side");
      writeFileSync(resolve(r, "a.md"), "side");
      git(r, "commit", "-qam", "side");
      git(r, "switch", "-q", "main");
      writeFileSync(resolve(r, "a.md"), "main");
      git(r, "commit", "-qam", "main");
      expect(() => git(r, "merge", "side")).toThrow();
    },
    ["a.md"],
  ],
  [
    "an untracked file inside a submodule",
    "diff",
    (r) => writeFileSync(resolve(submodule(r), "n.md"), "n"),
    [],
  ],
  [
    "an edit inside a submodule",
    "diff",
    (r) => writeFileSync(resolve(submodule(r), "a.md"), "x"),
    ["library"],
  ],
];

describe("the closing observation of a source capture", () => {
  it.each(STATES)("answers as the separate commands do: %s", (_name, decidedBy, change, paths) => {
    const root = repository();
    change(root);

    expect(readApart(root)).toEqual(paths);
    expect(captureConvergenceChangedPaths(root)).toEqual(paths);
    expect(observe(root).changed === null ? "diff" : "status").toBe(decidedBy);
    expect(observe(root).head).toBe(git(root, "rev-parse", "HEAD").trim());
  });

  it("leaves the index alone, so a user's own add never meets its lock", () => {
    const root = repository();
    // Same bytes under a new time: a status that may take the lock writes the new time down.
    utimesSync(resolve(root, "a.md"), new Date(0), new Date(0));
    const index = () => readFileSync(resolve(root, ".git/index")).toString("base64");
    const before = index();
    expect(captureConvergenceChangedPaths(root)).toEqual([]);
    expect(index()).toBe(before);
  });

  it("keeps the snapshot when only the index learns of bytes stored the same", () => {
    const root = repository();
    storedTheSame("text eol=lf", "one\ntwo\n", "one\r\ntwo\r\n")(root);
    const before = captureConvergenceSources(root, "policy").snapshotHash;
    git(root, "add", "a.md");
    expect(captureConvergenceSources(root, "policy").snapshotHash).toBe(before);
  });

  it("refuses a branch without a commit", () => {
    const root = emptyRepository();
    expect(observe(root).head).toBeNull();
    expect(() => captureConvergenceChangedPaths(root)).toThrow(
      expect.objectContaining({ code: "knowledge_job_source_unavailable" }),
    );
  });
});
