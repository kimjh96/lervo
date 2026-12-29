import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import { governingDocumentsFor, readGoverningIndex } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// What happens in the repository right after the next prefetch took its snapshot.
const afterSnapshot = vi.hoisted(() => ({ next: undefined as (() => Promise<void>) | undefined }));

vi.mock("../src/terminal-repository-snapshot.js", async (original) => {
  const real = await original<typeof import("../src/terminal-repository-snapshot.js")>();
  const captureTerminalRepositorySnapshot: typeof real.captureTerminalRepositorySnapshot = async (
    ...args
  ) => {
    const snapshot = await real.captureTerminalRepositorySnapshot(...args);
    const step = afterSnapshot.next;
    afterSnapshot.next = undefined;
    await step?.();
    return snapshot;
  };
  return { ...real, captureTerminalRepositorySnapshot };
});

const { prefetchRepositoryHealth } = await import("../src/repository-health-prefetch.js");
const { REPOSITORY_HEALTH_PATH } = await import("../src/repository-health-reader.js");

const GUIDE = "docs/guide.md";
const OTHER = "docs/other.md";
const BUILT = "docs/build/page.md";
const VENDORED = "vendor/lib.txt";
const GUIDE_TEXT = "# Guide\n\n[other](other.md) [library](../vendor/lib.txt)\n";

/**
 * The repository snapshot of the prefetch holds the files on disk outside the folders it leaves out
 * by name. The link web also follows Git's list of files, so these changes leave the snapshot alone.
 */
describe("the link web of a health prefetch", () => {
  let root: string;
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
  const put = async (path: string, content: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  /** The broken links health knows of after one prefetch, a minute after the last one. */
  const prefetch = async () => {
    vi.setSystemTime(Date.now() + 60_000);
    await prefetchRepositoryHealth(root);
    const health = JSON.parse(await readFile(join(root, REPOSITORY_HEALTH_PATH), "utf8")) as {
      measures: { brokenLinks: { value: { count: number } | null } };
    };
    return health.measures.brokenLinks.value?.count;
  };
  /** Prefetches until nothing more is kept, so the next one reuses all that it can. */
  const settle = async () => {
    await prefetch();
    await prefetch();
    return prefetch();
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "lervo-health-link-web-"));
    git("init", "-q");
    await applyInitPlan(await createInitPlan({ root, projectId: "prj_healthlinkweb" }));
    await (await openProjectStorage(root)).close();
    await put(GUIDE, GUIDE_TEXT);
    await put(OTHER, "# Other\n");
    await put(VENDORED, "library\n");
    await put(BUILT, "# Page\n\n[guide](../guide.md) `src/a.ts`\n");
    await put("src/a.ts", "export {};\n");
    git("add", "-A");
    git("commit", "-qm", "one");
    // A minute later, the files' stamps are old enough to say that nothing was written since.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
    expect(await settle()).toBe(0);
  });
  afterEach(async () => {
    vi.useRealTimers();
    await rm(root, { recursive: true, force: true });
  });

  it("finds the link a removal broke when the removal is committed", async () => {
    await rm(join(root, OTHER));
    await settle();
    git("commit", "-qam", "remove");
    expect(await prefetch()).toBe(1);
  });

  it("finds the link a move broke when the move is committed", async () => {
    await rename(join(root, OTHER), join(root, "docs/moved.md"));
    await settle();
    git("add", "-A");
    git("commit", "-qm", "move");
    expect(await prefetch()).toBe(1);
  });

  it("reads an edited document in a folder the snapshot leaves out", async () => {
    const governing = () =>
      governingDocumentsFor(readGoverningIndex(root, { paths: ["src/a.ts"] })!, "src/a.ts");
    expect(governing()).toEqual([BUILT]);
    await put(BUILT, "# Page\n\n[gone](gone.md)\n");
    expect(await prefetch()).toBe(1);
    expect(governing()).toEqual([]);
  });

  it("finds the link to a removed file in a folder the snapshot leaves out", async () => {
    git("rm", "-q", VENDORED);
    expect(await prefetch()).toBe(1);
  });

  it("answers for the files now when another prefetch ran since its snapshot", async () => {
    afterSnapshot.next = async () => {
      await put(GUIDE, "# Guide\n\n[gone](gone.md)\n");
      await prefetchRepositoryHealth(root);
    };
    expect(await prefetch()).toBe(1);
    await put(GUIDE, GUIDE_TEXT);
    expect(await prefetch()).toBe(0);
  });
});
