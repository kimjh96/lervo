// What the knowledge store view holds and which base it starts from.
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { openProjectStorage } from "@lervo/project-storage";
import { describe, expect, it } from "vitest";

// @ts-expect-error The verification scripts are plain ESM.
import { observeRepositoryChange } from "../../../scripts/distribution/changed-verification/git-changes.mjs";
import { runConvergenceByWriteRoute } from "../src/convergence-write-route.js";
import {
  DEFAULT_KNOWLEDGE_SUITE_ID,
  DEFAULT_KNOWLEDGE_SUITE_PATH,
  ensureDefaultKnowledgeSuite,
  loadConvergenceSuite,
} from "../src/default-knowledge-suite.js";
import { lintKnowledgeAuthorityAgreement } from "../src/knowledge-authority-agreement.js";
import { readKnowledgeItemPaths } from "../src/knowledge-store-item-paths.js";
import { retireKnowledgeStoreView } from "../src/knowledge-store-view-convergence.js";
import {
  knowledgeStoreViewLocation,
  knowledgeStoreViewOf,
} from "../src/knowledge-store-view-location.js";
import { readKnowledgeStore, writeKnowledge } from "../src/knowledge-store.js";
import { readKnowledgeOwnerWriteRoute } from "../src/knowledge-write-route.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import {
  isolateKnowledgeStoreState,
  temporaryDirectory,
  withStore,
} from "./knowledge-store-checkout-fixture.js";
import { git, rulePath, write } from "./knowledge-store-migration-fixture.js";
import {
  commitGuide,
  delegation,
  exists,
  GUIDE,
  guideIn,
  harvestOnly,
  INTEGRATION_REF,
  moved,
  now,
  RECORD,
  record,
  sync,
} from "./knowledge-store-view-fixture.js";

isolateKnowledgeStoreState();

describe("the knowledge store view", () => {
  it("builds its view from the store, as the repository would hold it, and never writes the checkout", async () => {
    const root = await moved();
    const head = git(root, "rev-parse", "HEAD");
    // An uncommitted edit stays out of the view: proposals are based on committed bytes only.
    await writeFile(join(root, "docs/guide.md"), "# Guide\n\nA local edit.\n");
    const location = await sync(root);
    expect(await readFile(join(location.viewRoot, RECORD), "utf8")).toBe(record("1"));
    expect(await exists(join(location.viewRoot, rulePath))).toBe(true);
    expect(await readFile(join(location.viewRoot, "docs/guide.md"), "utf8")).toBe(GUIDE);
    expect(
      await readFile(join(location.viewRoot, ".lervo/knowledge/policy.yaml"), "utf8"),
    ).toContain("authority: repository");
    expect(await exists(join(root, RECORD))).toBe(false);
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
    expect(git(root, "status", "--porcelain")).toBe(" M docs/guide.md\n");
    // The view runs under the parent's review, byte for byte; it records no other delegation.
    expect(
      await readFile(join(location.viewRoot, ".lervo/knowledge/convergence-delegation.json")),
    ).toEqual(await readFile(join(root, ".lervo/knowledge/convergence-delegation.json")));
    expect(git(root, "rev-parse", "--verify", INTEGRATION_REF).trim()).toBe(
      git(location.viewRoot, "rev-parse", "HEAD").trim(),
    );
    // Every writer in the view, including one in a canonical workspace under its state, writes
    // the view's bytes; only harvest writes the store.
    const workspace = join(
      location.viewRoot,
      ".lervo/state/knowledge/convergence-workspaces/a/worker",
    );
    await mkdir(join(workspace, ".lervo"), { recursive: true });
    await writeFile(
      join(workspace, ".lervo/project.yaml"),
      await readFile(join(location.viewRoot, ".lervo/project.yaml")),
    );
    for (const path of [location.viewRoot, workspace]) {
      expect(await knowledgeStoreViewOf(path)).not.toBeNull();
      expect(await readKnowledgeOwnerWriteRoute(path)).toEqual({ route: "view" });
    }
    expect(await readKnowledgeOwnerWriteRoute(root)).toEqual({ route: "store" });
    expect(await lintKnowledgeAuthorityAgreement(location.viewRoot)).toEqual([]);
    // The base's own changes, such as the policy, are never harvested.
    expect(await harvestOnly(root, location)).toEqual({ status: "unchanged" });
  });

  it("gives a verification the view's last base, not the commit the view was made at", async () => {
    const root = await moved();
    const { viewRoot } = await sync(root);
    expect(await observeRepositoryChange(viewRoot)).toEqual({
      base: git(viewRoot, "rev-parse", "HEAD").trim(),
      paths: [],
    });
    await write(root, "docs/other.md", "# Other\n\nMerged after the view was made.\n");
    git(root, "add", "docs/other.md");
    git(root, "commit", "--quiet", "-m", "docs: add another document");
    await sync(root);
    const base = git(viewRoot, "rev-parse", "HEAD").trim();
    expect(await readFile(join(viewRoot, "docs/other.md"), "utf8")).toContain("Merged after");
    await writeFile(join(viewRoot, "docs/guide.md"), "# Guide\n\nNormalized.\n");
    git(viewRoot, "commit", "--quiet", "-am", "docs: normalize");
    expect(await observeRepositoryChange(viewRoot)).toEqual({ base, paths: ["docs/guide.md"] });
  });

  it("drops moved files the store does not hold from the base and keeps a file's mode", async () => {
    const root = await moved({ cleanup: false });
    await writeFile(join(root, "tool.sh"), "#!/bin/sh\necho old\n", { mode: 0o755 });
    git(root, "add", "tool.sh");
    git(root, "commit", "--quiet", "-m", "chore: add a tool");
    let location = await sync(root);
    // Before the cleanup merges, the base holds the store's record, not a stale copy.
    expect(await readFile(join(location.viewRoot, RECORD), "utf8")).toBe(record("1"));
    await withStore(root, async (store) => {
      const ledger = readKnowledgeStore(store);
      const itemId = [...(await readKnowledgeItemPaths(store, ledger))].find(
        ([, path]) => path === RECORD,
      )![0];
      await writeKnowledge(store, {
        request: {
          requestId: `kwr_${"8".repeat(24)}`,
          origin: "lervo",
          baseVersion: ledger.version,
          afterRequestIds: [],
          changes: [{ itemId, kind: "normalization_result", contentHash: null }],
        },
        contents: new Map(),
        writer: "local",
      });
    });
    await writeFile(join(location.viewRoot, "tool.sh"), "#!/bin/sh\necho new\n");
    await harvestOnly(root, location);
    location = await sync(root);
    expect(await exists(join(location.viewRoot, RECORD))).toBe(false);
    expect(git(location.viewRoot, "ls-files", "-s", "tool.sh")).toMatch(/^100755 /u);
  });

  it("reads a suite the checkout never committed from the checkout, not from the view's tree", async () => {
    const root = await moved();
    const project = await openProjectStorage(root);
    try {
      expect(await ensureDefaultKnowledgeSuite({ storage: project, now: now() })).toBe(true);
    } finally {
      await project.close();
    }
    const suitePath = resolve(root, DEFAULT_KNOWLEDGE_SUITE_PATH);
    const ownerSuite = (await readFile(suitePath, "utf8")).replace(
      DEFAULT_KNOWLEDGE_SUITE_ID,
      "project.checks",
    );
    await write(root, ".lervo/verifications/project.checks.yaml", ownerSuite);
    const { viewRoot } = await sync(root);
    // A canonical worker's workspace lies under the view's own state.
    const workspace = resolve(viewRoot, ".lervo/state/workspaces/worker");
    await mkdir(workspace, { recursive: true });
    for (const runRoot of [viewRoot, workspace])
      for (const suiteId of [DEFAULT_KNOWLEDGE_SUITE_ID, "project.checks"])
        expect((await loadConvergenceSuite(runRoot, suiteId)).suiteId).toBe(suiteId);

    // Lervo's own suite goes back where it was installed, and the view stays as the base left it.
    await rm(suitePath);
    expect((await loadConvergenceSuite(viewRoot, DEFAULT_KNOWLEDGE_SUITE_ID)).suiteId).toBe(
      DEFAULT_KNOWLEDGE_SUITE_ID,
    );
    expect(await exists(suitePath)).toBe(true);
    expect(await exists(resolve(viewRoot, ".lervo/verifications"))).toBe(false);
    expect(git(viewRoot, "status", "--porcelain", "--untracked-files=all")).toBe("");
  });

  it("follows the owner's own commits on the base branch", async () => {
    const root = await moved();
    await commitGuide(root, "# Guide\n\nThe owner's unpushed line.\n");
    expect(await guideIn(await sync(root))).toContain("unpushed line");
  });

  it("drops what an earlier turn left untracked when the base moves, and keeps ignored state", async () => {
    const root = await moved();
    const { viewRoot } = await sync(root);
    const state = ".lervo/state/knowledge/turn.json";
    await write(viewRoot, "docs/left/unharvested.md", "# Left\n");
    await write(viewRoot, state, "{}\n");
    expect(git(viewRoot, "check-ignore", state).trim()).toBe(state);
    await commitGuide(root, "# Guide\n\nThe base moved.\n");
    expect(await guideIn(await sync(root))).toContain("The base moved.");
    expect(await exists(join(viewRoot, "docs/left/unharvested.md"))).toBe(false);
    expect(await readFile(join(viewRoot, state), "utf8")).toBe("{}\n");
  });

  it("runs under the checkout's newly reviewed delegation while the base stays", async () => {
    const root = await moved();
    const { viewRoot } = await sync(root);
    const base = git(viewRoot, "rev-parse", "HEAD");
    const path = ".lervo/knowledge/convergence-delegation.json";
    const reviewed = delegation("2098-01-01T00:00:00.000Z");
    expect(await readFile(join(viewRoot, path), "utf8")).not.toBe(reviewed);
    await write(root, path, reviewed);
    await sync(root);
    expect(await readFile(join(viewRoot, path), "utf8")).toBe(reviewed);
    expect(git(viewRoot, "rev-parse", "HEAD")).toBe(base);
  });

  it("reads the base branch, never the feature branch the checkout is on (ADR-0610)", async () => {
    const root = await moved();
    git(root, "push", "--quiet", "origin", "main");
    git(root, "checkout", "--quiet", "-b", "feature");
    await commitGuide(root, "# Guide\n\nUnfinished feature text.\n");
    const head = git(root, "rev-parse", "HEAD");
    const first = await sync(root);
    expect(await guideIn(first)).toBe(GUIDE);
    // A commit on the feature branch rebuilds nothing; a base that moved does.
    const built = git(first.viewRoot, "rev-parse", "HEAD");
    git(root, "commit", "--quiet", "--allow-empty", "-m", "wip");
    expect(git((await sync(root)).viewRoot, "rev-parse", "HEAD")).toBe(built);
    git(root, "reset", "--quiet", "--hard", head.trim());
    const merged = git(root, "rev-parse", "HEAD").trim();
    git(root, "update-ref", "refs/remotes/origin/main", merged);
    expect(await guideIn(await sync(root))).toContain("Unfinished feature text");
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
    expect(git(root, "status", "--porcelain")).toBe("");
  });

  it.each([
    [
      "names no branch",
      (root: string) => git(root, "update-ref", "-d", "refs/remotes/origin/main"),
    ],
    ["does not exist", (root: string) => git(root, "remote", "remove", "origin")],
  ])("reads the local base branch off it when origin %s", async (_state, change) => {
    const root = await moved();
    change(root);
    git(root, "checkout", "--quiet", "--detach");
    await commitGuide(root, "# Guide\n\nDetached text.\n");
    expect(await guideIn(await sync(root))).toBe(GUIDE);
  });

  it.each([
    ["on a feature branch", ["checkout", "--quiet", "-b", "feature"]],
    ["on a base branch with the owner's own commits", null],
  ] as const)(
    "keeps maintaining a checkout %s and writes nothing there",
    async (_state, branch) => {
      const root = await moved({ scannable: true });
      if (branch === null) await commitGuide(root, "# Guide\n\nThe owner's unpushed line.\n");
      else git(root, ...branch);
      const before = [git(root, "rev-parse", "HEAD"), git(root, "status", "--porcelain")];
      const storage = await openProjectStorage(root);
      try {
        const cycle = await runAutonomousKnowledgeWorker({
          storage,
          workerId: "beside-the-owner",
          provider: "claude",
          executable: join(root, "no-provider"),
          admissionDirectory: await temporaryDirectory("lervo-admission-"),
          liveWorkPending: async () => false,
        });
        expect(cycle).toMatchObject({ status: "processed" });
      } finally {
        await storage.close();
      }
      // Convergence reached the view.
      const location = knowledgeStoreViewLocation(await realpath(root));
      expect(await guideIn(location)).toBe(
        branch === null ? "# Guide\n\nThe owner's unpushed line.\n" : GUIDE,
      );
      expect([git(root, "rev-parse", "HEAD"), git(root, "status", "--porcelain")]).toEqual(before);
    },
  );

  it("runs convergence in the view under store authority and retires the view after a restore", async () => {
    const root = await moved();
    const storage = await openProjectStorage(root);
    let ranIn: string | null = null;
    try {
      await runConvergenceByWriteRoute(storage, async (runStorage) => {
        ranIn = runStorage.paths.repositoryRoot;
        return { state: "idle" } as never;
      });
    } finally {
      await storage.close();
    }
    const location = (await knowledgeStoreViewOf(ranIn!))!;
    expect(location.viewRoot).toBe(ranIn);
    expect(await retireKnowledgeStoreView(root)).toBe(true);
    expect(await exists(location.viewRoot)).toBe(false);
    expect(await exists(location.registrationPath)).toBe(false);
    // Repository authority starts the integration ref again from the checkout's HEAD.
    expect(() => git(root, "rev-parse", "--verify", "--quiet", INTEGRATION_REF)).toThrow();
  });
});
