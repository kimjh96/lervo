import { execFileSync } from "node:child_process";
import { readlinkSync, writeFileSync } from "node:fs";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import {
  buildRelationWeb,
  RELATION_WEB_STATE_PATH,
  writeRelationWebStore,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runKnowledgeCommand } from "../src/knowledge-command.js";
import { runKnowledgeFreshness } from "../src/knowledge-freshness-command.js";
import {
  freshnessContextBeforeCommit,
  freshnessNoticeAtCommit,
} from "../src/knowledge-freshness-gate.js";
import { GATE_WORK_UNTIL_MS, runKnowledgeGate } from "../src/knowledge-gate-command.js";
import { GATE_SECONDS, knowledgeGitHookScript } from "../src/knowledge-git-hooks.js";
import { heldOwnerRuleDeletion } from "../src/knowledge-rule-deletion-gate.js";
import { knowledgeReading } from "../src/terminal-knowledge-reading.js";
import { forgetFreshnessHandover, handedMisses } from "./freshness-handover-fixture.js";
import { limitedTo } from "./hook-delivery-fixture.js";

vi.mock("@lervo/repository-knowledge", async (importOriginal) => {
  const { notingFreshnessHandover } = await import("./freshness-handover-fixture.js");
  return notingFreshnessHandover(
    await importOriginal<typeof import("@lervo/repository-knowledge")>(),
  );
});

/** What runs once a gate has asked its claim whether HEAD, read by then, is the commit's start. */
const startRead = vi.hoisted(() => ({ done: () => {} }));
vi.mock("../src/knowledge-late-check.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/knowledge-late-check.js")>();
  return {
    ...original,
    checkClaimAt: (...input: Parameters<typeof original.checkClaimAt>) => {
      const claim = original.checkClaimAt(...input);
      if (claim === null) return null;
      const open = async () => {
        const answer = await claim.open();
        // After every step that waits on this answer, so the gate knows its start by then.
        setImmediate(() => startRead.done());
        return answer;
      };
      return { ...claim, open };
    },
  };
});

const roots: string[] = [];
afterEach(async () => {
  forgetFreshnessHandover();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const files: Record<string, string> = {
  "docs/architecture/system.md": "# System\n\nThe Hub runs `packages/hub/src/server.ts`.\n",
  "packages/hub/src/server.ts": "export const port = 1;\n",
};

/** A repository whose stored relation web predates a staged change to the code a document names. */
async function stagedCodeChange(stage = true): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-freshness-gate-"));
  roots.push(root);
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args]);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_freshnessgate" }));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  }
  git("add", "-A");
  git("commit", "-q", "-m", "chore: start");
  await mkdir(resolve(root, ".lervo/state"), { recursive: true });
  const web = buildRelationWeb({
    documents: [
      {
        path: "docs/architecture/system.md",
        content: files["docs/architecture/system.md"]!,
        role: "canonical_documents",
      },
    ],
    trackedFiles: Object.keys(files),
    packages: [],
    commands: [],
    lineage: [],
    archiveScopes: [],
    observedRevision: null,
  }).web;
  writeRelationWebStore(
    resolve(root, RELATION_WEB_STATE_PATH),
    web,
    new Date().toISOString(),
    "keep",
  );
  await writeFile(resolve(root, "packages/hub/src/server.ts"), "export const port = 2;\n");
  if (stage) git("add", "packages/hub/src/server.ts");
  return root;
}

function io(root: string) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      cwd: root,
      stdout: (message: string) => out.push(message),
      stderr: (message: string) => err.push(message),
    },
    out: () => out.join(""),
    err: () => err.join(""),
  };
}

const environment = { PATH: process.env.PATH, HOME: process.env.HOME };

describe("ADR-0716 commit gate in the CLI", () => {
  it("prints the documents a commit makes suspect and never holds it", async () => {
    const root = await stagedCodeChange();
    const run = io(root);
    expect(await runKnowledgeGate(["--action", "commit"], run.io, environment)).toBe(0);
    expect(run.err()).toContain(
      "docs/architecture/system.md:3  names packages/hub/src/server.ts, which this commit changes",
    );
    expect(run.err()).toContain("lervo knowledge freshness confirm <path>");
  });

  it("lists open suspects and settles one with confirm", async () => {
    const root = await stagedCodeChange();
    await runKnowledgeGate(["--action", "commit"], io(root).io, environment);
    const listed = io(root);
    expect(await runKnowledgeFreshness(["suspects"], listed.io)).toBe(0);
    expect(listed.out()).toContain("docs/architecture/system.md  open (commit_gate)");
    const confirmed = io(root);
    expect(
      await runKnowledgeFreshness(
        ["confirm", "docs/architecture/system.md", "--json"],
        confirmed.io,
      ),
    ).toBe(0);
    expect(JSON.parse(confirmed.out())).toMatchObject({
      documentPath: "docs/architecture/system.md",
      status: "confirmed",
    });
    const after = io(root);
    await runKnowledgeFreshness(["suspects"], after.io);
    expect(after.out()).toBe("No living document is suspect.\n");
    const again = io(root);
    expect(await runKnowledgeFreshness(["confirm", "docs/architecture/system.md"], again.io)).toBe(
      1,
    );
    expect(again.err()).toContain("has no open freshness suspicion");
  });

  it("says so when a confirmation could not read what the paths behind it hold", async () => {
    const root = await stagedCodeChange();
    await runKnowledgeGate(["--action", "commit"], io(root).io, environment);
    await writeFile(resolve(root, ".git/index"), "not an index");
    const confirmed = io(root);
    expect(
      await runKnowledgeFreshness(["confirm", "docs/architecture/system.md"], confirmed.io),
    ).toBe(0);
    expect(confirmed.out()).toContain("Confirmed docs/architecture/system.md still holds");
    expect(confirmed.out()).toMatch(
      /^confirmed_paths_unreadable: Lervo could not read .+ the background may ask about this document again\.$/mu,
    );
  });

  it("says it is unknown what is suspect when the recorded suspicions cannot be read", async () => {
    const root = await stagedCodeChange();
    await runKnowledgeGate(["--action", "commit"], io(root).io, environment);
    await writeFile(
      resolve(root, ".lervo/state/knowledge/freshness-suspicions/sets.json"),
      '{"schemaVersion":',
    );
    const listed = io(root);
    expect(await runKnowledgeFreshness(["suspects"], listed.io)).toBe(1);
    expect(listed.out()).toBe("");
    expect(listed.err()).toMatch(/^freshness_suspicions_unreadable: /u);
    const confirmed = io(root);
    expect(
      await runKnowledgeFreshness(["confirm", "docs/architecture/system.md"], confirmed.io),
    ).toBe(1);
    expect(confirmed.err()).toContain(
      "freshness_suspicions_unreadable: Lervo could not read the recorded suspicions, so it is unknown whether docs/architecture/system.md is suspect.",
    );
  });

  it("names its decision before it prints the documents, which the suspicion set keeps either way", async () => {
    // The hook acts on a named decision at its deadline, so a notice printed after that is not
    // shown at the commit; the documents stay suspect in the store for `suspects` to list.
    const root = await stagedCodeChange();
    const claim = resolve(root, ".git/lervo/checks/lervo-gate.abcdefghij");
    await mkdir(dirname(claim), { recursive: true });
    const run = io(root);
    const named: string[] = [];
    const stderr = run.io.stderr;
    run.io.stderr = (message: string) => {
      if (message.includes("which this commit changes")) named.push(readlinkSync(claim));
      return stderr(message);
    };
    expect(
      await runKnowledgeGate(["--action", "commit", "--claim", claim], run.io, environment),
    ).toBe(0);
    expect(named).toEqual(["allowed"]);
    expect(await readlink(claim)).toBe("allowed");
    const listed = io(root);
    expect(await runKnowledgeFreshness(["suspects"], listed.io)).toBe(0);
    expect(listed.out()).toContain("docs/architecture/system.md  open (commit_gate)");
  });

  it("checks a commit at the provider hook only where Lervo's pre-commit hook does not run", async () => {
    const root = await stagedCodeChange();
    const commit = [{ kind: "action" as const, action: "commit" as const }];
    const now = new Date();
    expect(
      await freshnessContextBeforeCommit({
        workingDirectory: root,
        calls: [{ kind: "read", paths: [] }],
        now,
      }),
    ).toBeNull();
    expect(
      await freshnessContextBeforeCommit({ workingDirectory: root, calls: commit, now }),
    ).toContain("docs/architecture/system.md:3");
    await writeFile(resolve(root, ".git/hooks/pre-commit"), knowledgeGitHookScript("pre-commit"));
    expect(
      await freshnessContextBeforeCommit({ workingDirectory: root, calls: commit, now }),
    ).toBeNull();
  });

  /**
   * A merge that stopped on a conflict, now resolved, whose other side changed the named code.
   * With `ours: "document"`, this side changed the document that names it, and with
   * `"document_both"` the other side changed another line of it, which Git merges by itself.
   */
  async function resolvedMerge(
    theirs: "edit" | "delete" = "edit",
    ours: "note" | "document" | "document_both" = "note",
  ) {
    const root = await stagedCodeChange(false);
    const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args]);
    const write = (path: string, text: string) => writeFile(resolve(root, path), text);
    const document = resolve(root, "docs/architecture/system.md");
    await write("notes.txt", "theirs\n");
    git("switch", "-q", "-c", "theirs");
    if (ours === "document_both")
      await writeFile(document, `Read this first.\n\n${await readFile(document, "utf8")}`);
    if (theirs === "delete") await rm(resolve(root, "packages/hub/src/server.ts"));
    git("add", "notes.txt", "packages", "docs");
    git("commit", "-q", "-m", "chore: change the server");
    git("switch", "-q", "main");
    await write("notes.txt", "ours\n");
    if (ours !== "note") await appendFile(document, "\nThe port is 1.\n");
    git("add", "notes.txt", "docs");
    git("commit", "-q", "-m", "chore: write a note");
    expect(() => execFileSync("git", ["-C", root, "merge", "theirs"], { stdio: "pipe" })).toThrow();
    await write("notes.txt", "both\n");
    git("add", "notes.txt");
    const writeServer = async (text: string) => {
      await mkdir(resolve(root, "packages/hub/src"), { recursive: true });
      await write("packages/hub/src/server.ts", text);
    };
    return { root, git, writeServer };
  }
  const gated = async (root: string) => {
    const run = io(root);
    expect(await runKnowledgeGate(["--action", "commit"], run.io, environment)).toBe(0);
    return run.err();
  };

  it("asks nothing about a change that only the other side of a merge made", async () => {
    const { root, writeServer } = await resolvedMerge();
    // An edit that is not staged is not in this commit.
    await writeServer("export const port = 3;\n");
    expect(await gated(root)).not.toContain("docs/architecture/system.md");
    expect(handedMisses(root)).toEqual([]);
  });

  it.each(["staged", "working_tree"] as const)(
    "asks about the other side's change in a document this side wrote (%s)",
    async (scope) => {
      // The other side's commit was checked before this side's text was there to check.
      const { root } = await resolvedMerge("edit", "document");
      expect(
        await freshnessNoticeAtCommit({ workingDirectory: root, now: new Date(), scope }),
      ).toContain("docs/architecture/system.md:3");
    },
  );

  it.each(["staged", "working_tree"] as const)(
    "asks about a document whose two sides Git merged by itself, until the merge edits it (%s)",
    async (scope) => {
      const { root, git } = await resolvedMerge("edit", "document_both");
      const notice = () =>
        freshnessNoticeAtCommit({ workingDirectory: root, now: new Date(), scope });
      expect(await notice()).toContain("docs/architecture/system.md");
      await appendFile(resolve(root, "docs/architecture/system.md"), "\nThe port is 2 now.\n");
      git("add", "docs");
      expect(await notice()).toBeNull();
    },
  );

  it.each([
    ["exit 129", "merge_tree_unsupported"],
    ["exit 128", "merge_tree_failed"],
    ["exit 0", "merge_tree_failed"],
    ["exec sleep 60", "merge_tree_timed_out"],
  ])("says why Git could not say what it merged by itself (%s)", async (answer, code) => {
    const { root, git } = await resolvedMerge("edit", "document_both");
    await appendFile(resolve(root, "docs/architecture/system.md"), "\nThe port is 2 now.\n");
    git("add", "docs");
    const shims = resolve(root, ".git/shims");
    await mkdir(shims);
    const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    await writeFile(
      resolve(shims, "git"),
      `#!/bin/sh\n[ "$1" = merge-tree ] && ${answer}\nexec "${real}" "$@"\n`,
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${shims}${delimiter}${process.env.PATH}`);
    // Longer than a read of this repository takes, and shorter than the Git that does not answer.
    if (code === "merge_tree_timed_out") limitedTo({ commitPaths: 5_000 });
    try {
      const notice = await freshnessNoticeAtCommit({ workingDirectory: root, now: new Date() });
      // The document this merge edited is listed too, and the notice says why it may be.
      expect(notice).toContain("docs/architecture/system.md");
      expect(notice).toContain(`\n${code}: Lervo could not read what Git merged by itself`);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("asks about a file that a merge resolves to bytes neither side had", async () => {
    const { root, git, writeServer } = await resolvedMerge();
    await writeServer("export const port = 3;\n");
    git("add", "packages");
    expect(await gated(root)).toContain("docs/architecture/system.md:3");
  });

  it("counts an untracked file before a command that ends a merge", async () => {
    const { root, writeServer } = await resolvedMerge("delete");
    const notice = () =>
      freshnessNoticeAtCommit({ workingDirectory: root, now: new Date(), scope: "working_tree" });
    expect(await notice()).toBeNull();
    // The other side deleted it, and Git does not track the file written again.
    await writeServer("export const port = 4;\n");
    expect(await notice()).toContain("docs/architecture/system.md:3");
  });

  it("checks every staged path, past the gate's 256", async () => {
    const root = await stagedCodeChange();
    for (let index = 0; index < 300; index++) {
      const path = `generated/file-${String(index).padStart(3, "0")}.txt`;
      await mkdir(dirname(resolve(root, path)), { recursive: true });
      await writeFile(resolve(root, path), `${index}\n`);
    }
    execFileSync("git", ["-C", root, "add", "generated"]);
    const now = new Date();
    // `generated/` sorts before `packages/`, so the named file is past the first 256 paths.
    expect(await freshnessNoticeAtCommit({ workingDirectory: root, now })).toContain(
      "docs/architecture/system.md:3",
    );
  });

  it("records a gate past its own bound as unchecked, inside the hook's watchdog", async () => {
    const root = await stagedCodeChange();
    const run = io(root);
    // An instant already passed: the gate has no time left for the freshness check.
    const until = performance.now();
    expect(
      await runKnowledgeGate(["--action", "commit"], run.io, environment, new Date(), until),
    ).toBe(0);
    expect(run.err()).toContain(
      "Lervo could not check documents for this commit (deadline_exceeded)",
    );
    // With no claim to say whether the commit has run, HEAD read past the bound is not its start.
    expect(
      handedMisses(root).map(({ reasonCode, baseRevision }) => ({ reasonCode, baseRevision })),
    ).toEqual([{ reasonCode: "deadline_exceeded", baseRevision: undefined }]);
    let listed = false;
    const notice = await freshnessNoticeAtCommit({
      workingDirectory: root,
      now: new Date(),
      until: performance.now(),
      listPaths: async () => {
        listed = true;
        return [];
      },
    });
    expect(notice).toContain("(deadline_exceeded)");
    expect(listed).toBe(false);
  });

  it("names the commit HEAD was on in a miss, also from a linked worktree's hook (pli_a46381fb)", async () => {
    const root = await stagedCodeChange();
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
    const linked = resolve(root, "../", `${basename(root)}-linked`);
    roots.push(linked);
    const first = git("rev-parse", "HEAD");
    git("worktree", "add", "-q", "-b", "side", linked);
    git("commit", "-q", "-m", "chore: go on");
    const second = git("rev-parse", "HEAD");
    const miss = (workingDirectory: string) =>
      freshnessNoticeAtCommit({
        workingDirectory,
        now: new Date(),
        listPaths: () => Promise.reject(new Error("no listing")),
      });
    await miss(root);
    // Git names its directory to a hook of a linked worktree.
    vi.stubEnv(
      "GIT_DIR",
      execFileSync("git", ["-C", linked, "rev-parse", "--absolute-git-dir"], {
        encoding: "utf8",
      }).trim(),
    );
    try {
      await miss(linked);
    } finally {
      vi.unstubAllEnvs();
    }
    // This project is not registered on the host, so the linked worktree keeps its own record.
    const starts = (checkout: string) => handedMisses(checkout).map((item) => item.baseRevision);
    expect([starts(root), starts(linked)]).toEqual([[second], [first]]);
  });

  it("keeps a linked worktree's miss in the main checkout, which outlives it", async () => {
    const root = await stagedCodeChange();
    const linked = resolve(root, "../", `${basename(root)}-linked`);
    roots.push(linked);
    execFileSync("git", ["-C", root, "worktree", "add", "-q", "-b", "side", linked]);
    // Its event store is what makes the main checkout the one that keeps the project's evidence.
    await mkdir(resolve(root, ".lervo/data"), { recursive: true });
    await writeFile(resolve(root, ".lervo/data/events.sqlite"), "");
    await freshnessNoticeAtCommit({
      workingDirectory: linked,
      now: new Date(),
      listPaths: () => Promise.reject(new Error("no listing")),
    });
    expect([handedMisses(root).length, handedMisses(linked).length]).toEqual([1, 0]);
  });

  /** A `PATH` whose Git runs `script` first. */
  async function gitRunningFirst(script: (folder: string) => string) {
    const folder = await mkdtemp(resolve(tmpdir(), "lervo-gate-git-"));
    roots.push(folder);
    const git = execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim();
    await writeFile(resolve(folder, "git"), `#!/bin/sh\n${script(folder)}\nexec '${git}' "$@"\n`, {
      mode: 0o755,
    });
    return { folder, path: `${folder}:${process.env.PATH}` };
  }

  const listing = (end: string) => `case "$*" in *--cached*) ${end} ;; esac`;
  it.each([
    {
      cause: "Git ran into its limit",
      git: listing("exec sleep 30"),
      miss: { reasonCode: "staged_paths_timed_out" },
    },
    {
      cause: "Git failed",
      git: listing("echo 'fatal: index file corrupt' >&2; exit 128"),
      miss: {
        reasonCode: "staged_paths_unavailable",
        failure: "git exited with 128: fatal: index file corrupt",
      },
    },
    {
      cause: "Lervo's own code failed",
      listPaths: () => Promise.reject(new TypeError("paths.map is not a function")),
      miss: {
        reasonCode: "check_failed",
        failure: "TypeError: paths.map is not a function",
      },
    },
  ])("records a commit whose paths it could not list: $cause", async ({ git, listPaths, miss }) => {
    const root = await stagedCodeChange();
    if (miss.reasonCode === "staged_paths_timed_out") limitedTo({ commitPaths: 500 });
    if (git !== undefined) vi.stubEnv("PATH", (await gitRunningFirst(() => git)).path);
    try {
      const asked = { workingDirectory: root, now: new Date() };
      expect(
        await freshnessNoticeAtCommit(listPaths === undefined ? asked : { ...asked, listPaths }),
      ).toBe(
        `Lervo could not check documents for this commit (${miss.reasonCode}); the turn end, else the resident, checks it.`,
      );
    } finally {
      vi.unstubAllEnvs();
    }
    const [{ reasonCode, failedStep, failure }, ...more] = handedMisses(root) as [
      ReturnType<typeof handedMisses>[number],
    ];
    expect({ reasonCode, failedStep, failure }).toEqual({
      failure: undefined,
      ...miss,
      failedStep: "staged_paths",
    });
    expect(more).toEqual([]);
  });

  /** Runs the commit gate with a Git that runs `script` first, in an AI's session. */
  async function gateWithGit(
    root: string,
    script: (folder: string) => string,
    claim: string[] = [],
    until?: number,
  ) {
    const { folder, path } = await gitRunningFirst(script);
    vi.stubEnv("PATH", path);
    const run = io(root);
    try {
      const session = { ...environment, PATH: path, CLAUDE_CODE_SESSION_ID: "session-1" };
      const args = ["--action", "commit", ...claim];
      expect(await runKnowledgeGate(args, run.io, session, new Date(), until)).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
    return { folder, err: run.err() };
  }

  // Under load the gate's time was gone before its document check began, and 67 of 71 such misses
  // named no start, so no turn end could make up for them (pli_a46381fb).
  it("names the commit's start in a miss with no time left, and none once the hook let it run", async () => {
    const root = await stagedCodeChange();
    const head = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" });
    const claims = await mkdtemp(resolve(tmpdir(), "lervo-gate-claims-"));
    roots.push(claims);
    // The rule check's Git answers only once the start is read, so the gate decides after it on
    // any host. Without that order a slow host decides first, and the miss rightly names no start.
    const gate = (id: string) =>
      gateWithGit(
        root,
        (at) => {
          startRead.done = () => writeFileSync(resolve(at, "start-read"), "");
          return `case "$*" in *instructions/generated*) while [ -d '${at}' ] && [ ! -e '${at}/start-read' ]; do sleep 0.05; done ;; esac`;
        },
        ["--claim", resolve(claims, id)],
        performance.now(),
      ).finally(() => {
        startRead.done = () => {};
      });
    await gate("in-time");
    // The hook stopped waiting before the gate read HEAD, which may be on the new commit by then.
    await symlink("deadline", resolve(claims, "too-late"));
    await gate("too-late");
    expect(
      handedMisses(root).map(({ reasonCode, failedStep, baseRevision }) => ({
        reasonCode,
        failedStep,
        baseRevision,
      })),
    ).toEqual([
      {
        reasonCode: "deadline_exceeded",
        failedStep: "before_check",
        baseRevision: head.trim(),
      },
      { reasonCode: "deadline_exceeded", failedStep: "before_check", baseRevision: undefined },
    ]);
  });

  it("lists what is staged once, and the rules' folder for the rule check (pli_a46381fb)", async () => {
    const root = await stagedCodeChange();
    const { folder, err } = await gateWithGit(root, (at) => `printf '%s\\n' "$*" >> '${at}/calls'`);
    expect(err).toContain("docs/architecture/system.md:3");
    const listings = (await readFile(resolve(folder, "calls"), "utf8"))
      .split("\n")
      .filter((call) => /(?:^| )diff .*--cached/u.test(call));
    expect(listings).toHaveLength(2);
    expect(listings.filter((call) => call.includes("docs/instructions/generated"))).toHaveLength(1);
  });

  it("stops waiting for a Git that does not list the staged paths, and records the miss", async () => {
    const root = await stagedCodeChange();
    // The whole list ends only once the gate has returned; the rule check's own list is not held up.
    const { folder, err } = await gateWithGit(
      root,
      (at) =>
        `case "$*" in *instructions/generated*) ;; *" diff --cached "*) while [ -d '${at}' ] && [ ! -e '${at}/returned' ]; do sleep 0.05; done ;; esac`,
    );
    await writeFile(resolve(folder, "returned"), "");
    expect(err).toContain("Lervo could not check documents for this commit");
    expect(handedMisses(root)).toMatchObject([
      { enforcementPoint: "commit_gate", failedStep: "staged_paths" },
    ]);
  });

  /** Stages an owner rule beside the code change, and its deletion once it is committed. */
  async function stageOwnerRule(root: string, change: "added" | "deleted"): Promise<void> {
    const rule = `docs/instructions/generated/rule_${"a".repeat(24)}.md`;
    await mkdir(dirname(resolve(root, rule)), { recursive: true });
    await writeFile(resolve(root, rule), "# Use Korean.\n");
    execFileSync("git", ["-C", root, "add", rule]);
    if (change === "added") return;
    execFileSync("git", ["-C", root, "commit", "-q", "-m", "docs: add a rule"]);
    execFileSync("git", ["-C", root, "rm", "-q", rule]);
  }

  /** The Git process `script` left its ID of is gone, well before its sleep would end by itself. */
  async function expectGitEnded(folder: string): Promise<void> {
    const pid = Number(await readFile(resolve(folder, "pid"), "utf8"));
    expect(pid).toBeGreaterThan(0);
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(/ESRCH/u), {
      timeout: 10_000,
      interval: 50,
    });
  }

  const hangIn = (calls: string) => (at: string) =>
    `case "$*" in ${calls} echo $$ > '${at}/pid'; exec sleep 60 ;; esac`;

  it("ends a Git that hangs in the whole list with the document check (pli_a46381fb)", async () => {
    const { folder } = await gateWithGit(
      await stagedCodeChange(),
      hangIn(`*instructions/generated*) ;; *" diff --cached "*)`),
    );
    await expectGitEnded(folder);
  });

  it.each([
    ["the rules' folder list", `*instructions/generated*)`],
    ["a read of one rule's bytes", `*" rev-parse -q --verify MERGE_HEAD"*)`],
  ])("ends a rule check's Git that hangs in %s, and fails the check", async (_name, calls) => {
    const root = await stagedCodeChange();
    await stageOwnerRule(root, "added");
    const { folder, path } = await gitRunningFirst(hangIn(calls));
    vi.stubEnv("PATH", path);
    try {
      const session = { ...environment, PATH: path, CLAUDE_CODE_SESSION_ID: "session-1" };
      await expect(
        // Long enough for a loaded host to start the Git that hangs, far short of its 60 seconds.
        heldOwnerRuleDeletion(root, session, performance.now() + 4_000),
      ).rejects.toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
    await expectGitEnded(folder);
  });

  it("records a rule change that a slow Git lists after the hook's wait as a late hold", async () => {
    const root = await stagedCodeChange(false);
    await stageOwnerRule(root, "deleted");
    const checks = resolve(root, ".git/lervo/checks");
    await mkdir(checks, { recursive: true });
    const claim = resolve(checks, "check-1");
    // The hook has let the commit go, and Git answers only after the whole of the hook's wait.
    await symlink("deadline", claim);
    await gateWithGit(
      root,
      () => `case "$*" in *instructions/generated*) sleep ${GATE_SECONDS + 0.5} ;; esac`,
      ["--claim", claim],
    );
    const marker = await readFile(resolve(root, ".git/lervo/failed-open"), "utf8");
    expect(marker).toMatch(/deadline check-1 held/u);
    expect(marker).not.toContain("check_failed");
  });

  it("lists the staged paths when less than a second is left", async () => {
    const root = await stagedCodeChange();
    // A gate whose acknowledgement took more than half a second leaves less than the listing's
    // second, and almost never a whole number of milliseconds.
    const notice = await freshnessNoticeAtCommit({
      workingDirectory: root,
      now: new Date(),
      until: performance.now() + 999.5,
    });
    expect(notice).toContain("docs/architecture/system.md:3");
  });

  it("bounds `lervo knowledge gate` by its process's time, as the hook's watchdog counts", async () => {
    const root = await stagedCodeChange();
    // A process older than the bound stands for a gate whose start and acknowledgement were slow.
    while (performance.now() <= GATE_WORK_UNTIL_MS)
      await new Promise((resolve) => setTimeout(resolve, 50));
    for (const name of ["LERVO_AGENT_ID", "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID"])
      vi.stubEnv(name, "");
    const run = io(root);
    try {
      expect(await runKnowledgeCommand(["gate", "--action", "commit"], run.io)).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(run.err()).toContain("(deadline_exceeded)");
    expect(handedMisses(root).map((item) => item.reasonCode)).toEqual(["deadline_exceeded"]);
  });

  it.each([["git add -A && git commit -m x"], ["git commit -am x"]])(
    "sees the changes `%s` will stage at the provider hook",
    async (command) => {
      const root = await stagedCodeChange(false);
      const calls = knowledgeReading("claude")!.toolCalls("Bash", { command }, root);
      const notice = await freshnessContextBeforeCommit({
        workingDirectory: root,
        calls,
        now: new Date(),
      });
      expect(notice).toContain(
        "Lervo checked every change this command may commit, staged or not.",
      );
      expect(notice).toContain(
        "docs/architecture/system.md:3  names packages/hub/src/server.ts, which this commit changes",
      );
    },
  );
});
