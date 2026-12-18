import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, sep } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  defaultRepositoryKnowledgePolicy,
  scanRepositoryKnowledge,
  withRepositoryScansAbandonedBy,
} from "../src/index.js";

/**
 * ADR-0825: an abandoned scan stops at its next directory listing or file read, not after the
 * whole walk or read pass. The scan's own filesystem calls are counted here, and the abandonment
 * is fired from inside one of them, so the count after it is exact (Orin's M5 on #1747).
 */
const watched = vi.hoisted(() => ({
  listings: [] as string[],
  opens: [] as string[],
  onCall: null as ((kind: "listing" | "open", path: string) => void) | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readdir: ((path: string, options: never) => {
      watched.listings.push(String(path));
      watched.onCall?.("listing", String(path));
      return actual.readdir(path, options);
    }) as typeof actual.readdir,
    open: ((path: string, flags: never) => {
      watched.opens.push(String(path));
      watched.onCall?.("open", String(path));
      return actual.open(path, flags);
    }) as typeof actual.open,
  };
});

const AREAS = 12;
const FILES_PER_AREA = 4;
const roots: string[] = [];

beforeEach(() => {
  watched.listings.length = 0;
  watched.opens.length = 0;
  watched.onCall = null;
});
afterEach(async () => {
  watched.onCall = null;
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

/** A repository of areas, each a directory of files, so a walk and a read pass both take turns. */
async function repository(): Promise<string> {
  const root = await fs.mkdtemp(resolve(tmpdir(), "lervo-scan-abandon-"));
  roots.push(root);
  execFileSync("git", ["init", "-q"], { cwd: root, stdio: "ignore" });
  for (let area = 0; area < AREAS; area += 1) {
    const directory = resolve(root, `area-${String(area).padStart(2, "0")}`);
    await fs.mkdir(directory);
    for (let file = 0; file < FILES_PER_AREA; file += 1)
      await fs.writeFile(resolve(directory, `note-${file}.md`), `# Note ${area}.${file}\n`);
  }
  return root;
}

const inAreas = (root: string, path: string) => path.startsWith(`${root}${sep}area-`);

/**
 * Scans `root`, abandoning the scan inside the `nth` call of `kind` within its areas. The signal
 * is the scan's own, or, for `surrounding`, only the signal of the run the scan is inside.
 */
async function abandonAt(
  root: string,
  kind: "listing" | "open",
  nth: number,
  by: "own" | "surrounding" = "own",
) {
  const controller = new AbortController();
  const reason = new Error("abandoned");
  let seen = 0;
  let callsAtAbort = { listings: 0, opens: 0 };
  watched.onCall = (called, path) => {
    if (called !== kind || !inAreas(root, path) || controller.signal.aborted) return;
    seen += 1;
    if (seen < nth) return;
    callsAtAbort = { listings: watched.listings.length, opens: watched.opens.length };
    controller.abort(reason);
  };
  const scan = () =>
    scanRepositoryKnowledge({
      repositoryRoot: root,
      projectId: "prj_scanabandonfixture",
      policy: defaultRepositoryKnowledgePolicy,
      ...(by === "own" ? { signal: controller.signal } : {}),
    });
  await expect(
    by === "own" ? scan() : withRepositoryScansAbandonedBy(controller.signal, scan),
  ).rejects.toBe(reason);
  watched.onCall = null;
  return {
    listingsAfter: watched.listings
      .slice(callsAtAbort.listings)
      .filter((path) => inAreas(root, path)),
    opensAfter: watched.opens.slice(callsAtAbort.opens).filter((path) => inAreas(root, path)),
  };
}

it("lists no further directory once its scan was abandoned during the walk", async () => {
  const root = await repository();
  const { listingsAfter, opensAfter } = await abandonAt(root, "listing", 3);
  expect(listingsAfter).toEqual([]);
  expect(opensAfter).toEqual([]);
});

it("reads no further file once its scan was abandoned during the read pass", async () => {
  const root = await repository();
  // Every area was listed before any file is read, so this abandons the read pass itself.
  const { listingsAfter, opensAfter } = await abandonAt(root, "open", 5);
  expect(listingsAfter).toEqual([]);
  expect(opensAfter).toEqual([]);
});

// ADR-0832: a resident cycle abandons a scan that a stage started without passing any signal.
it("stops a scan without its own signal once the run it is inside abandons its scans", async () => {
  const root = await repository();
  const { listingsAfter, opensAfter } = await abandonAt(root, "open", 5, "surrounding");
  expect(listingsAfter).toEqual([]);
  expect(opensAfter).toEqual([]);
});
