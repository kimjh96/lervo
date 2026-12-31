import { execFileSync } from "node:child_process";
import { utimesSync, writeFileSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { fileStampRacy } from "../src/file-stamp.js";
import { defaultRepositoryKnowledgePolicy, type RepositoryKnowledgeScan } from "../src/index.js";
import {
  repositoryScanFingerprintHolds,
  repositoryScanFingerprintRacy,
} from "../src/scan-fingerprint.js";
import { RepositoryScanObservations } from "../src/scan-observations.js";
import type { ScannedBytesCheck } from "../src/scan-moved-files.js";
import { scannedBytesCheck } from "../src/scanned-bytes.js";
import { scanRepositoryKnowledgeFingerprinted } from "../src/scanner.js";
import { SourceUnitCache } from "../src/source-unit-cache.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function git(root: string, ...args: string[]): void {
  execFileSync("git", args, { cwd: root, stdio: "ignore" });
}

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-scan-observations-"));
  roots.push(root);
  git(root, "init", "-q");
  await mkdir(resolve(root, "docs"));
  await writeFile(resolve(root, "README.md"), "# Repository\n");
  await writeFile(resolve(root, "docs/guide.md"), "# Guide\n\nFirst version.\n");
  git(root, "add", ".");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
  return root;
}

/** A clock past the racy window of every file a fixture wrote, so stamps alone vouch for bytes. */
const settled = () => Date.now() + 60_000;

/** A clock from before every write of a fixture, so every stamp is racy however slowly it ran. */
const justWritten = () => 0;

const scanned = (root: string, observations: RepositoryScanObservations) =>
  scanRepositoryKnowledgeFingerprinted(
    {
      repositoryRoot: root,
      projectId: "prj_scanobservationfixture",
      policy: defaultRepositoryKnowledgePolicy,
    },
    observations,
    new SourceUnitCache(),
  );

const bytesOf = (scan: Pick<RepositoryKnowledgeScan, "sources">) =>
  scannedBytesCheck(scan.sources, defaultRepositoryKnowledgePolicy.publicationRoot);

type ScannedSources = Pick<RepositoryKnowledgeScan, "sources">;

const paths = (scan: ScannedSources) => scan.sources.map((source) => source.path);
const contentHash = (scan: ScannedSources, path: string) =>
  scan.sources.find((source) => source.path === path)?.contentHash;

it("scans with what a missed reuse check observed, and the next check sees what came after", async () => {
  const root = await repository();
  const first = await scanned(root, new RepositoryScanObservations(settled));
  await appendFile(resolve(root, "docs/guide.md"), "Second version.\n");
  const observations = new RepositoryScanObservations(settled);
  expect(await repositoryScanFingerprintHolds(first.fingerprint!, () => false, observations)).toBe(
    false,
  );
  // Written after the check listed docs/, so only a scan that lists docs/ again reads it.
  await writeFile(resolve(root, "docs/later.md"), "# Later\n");

  const second = await scanned(root, observations);
  const current = await scanned(root, new RepositoryScanObservations(settled));

  expect(paths(second.scan)).not.toContain("docs/later.md");
  expect(paths(current.scan)).toContain("docs/later.md");
  expect(contentHash(second.scan, "docs/guide.md")).toBe(
    contentHash(current.scan, "docs/guide.md"),
  );
  expect(contentHash(second.scan, "docs/guide.md")).not.toBe(
    contentHash(first.scan, "docs/guide.md"),
  );
  const again = new RepositoryScanObservations(settled);
  expect(await repositoryScanFingerprintHolds(second.fingerprint!, () => false, again)).toBe(false);
});

it("observes the repository anew when a scan attempt meets a change under it", async () => {
  const root = await repository();
  const observations = new RepositoryScanObservations(settled);
  await observations.stat(resolve(root, "docs/guide.md"));
  // The kept stat now names a size the bytes no longer have, so the first attempt fails.
  await appendFile(resolve(root, "docs/guide.md"), "Second version.\n");

  const changed = await scanned(root, observations);
  const current = await scanned(root, new RepositoryScanObservations(settled));

  expect(contentHash(changed.scan, "docs/guide.md")).toBe(
    contentHash(current.scan, "docs/guide.md"),
  );
});

it("judges a stamp racy at the time its stat was asked for, not when the scan records it", async () => {
  const root = await repository();

  const recent = await scanned(root, new RepositoryScanObservations(justWritten));
  const later = await scanned(root, new RepositoryScanObservations(settled));

  expect(repositoryScanFingerprintRacy(recent.fingerprint!)).toBe(true);
  expect(repositoryScanFingerprintRacy(later.fingerprint!)).toBe(false);
});

/** A scan of racy files alone, more of them than are read at once. */
async function scannedInGroups() {
  const root = await repository();
  for (let file = 0; file < 130; file++)
    await writeFile(resolve(root, `docs/more-${file}.md`), `# File ${file}\n`);
  return scanned(root, new RepositoryScanObservations(justWritten));
}

it("reads every racy file, so one with the same stamp but other bytes counts as changed", async () => {
  // The changed file is in a later group than the first.
  const { fingerprint, scan } = await scannedInGroups();
  const files = [...fingerprint!.files.keys()];
  const holds = (bytesHold: ScannedBytesCheck) =>
    repositoryScanFingerprintHolds(
      fingerprint!,
      bytesHold,
      new RepositoryScanObservations(justWritten),
    );

  const scannedBytes = bytesOf(scan);
  expect(await holds(scannedBytes)).toBe(true);
  // A stamp's change time cannot be put back, so the scanned side is what differs here.
  for (const changed of [files[0]!, files.at(-1)!])
    expect(
      await holds((path, bytes) =>
        scannedBytes(path, path === changed ? Buffer.from("other bytes") : bytes),
      ),
    ).toBe(false);
});

it("asks for the bytes of a racy file only when the scan read them", async () => {
  const root = await repository();
  await writeFile(resolve(root, "shot.png"), "picture");
  const limit = defaultRepositoryKnowledgePolicy.limits.maxFileBytes;
  await writeFile(resolve(root, "big.txt"), "a".repeat(limit + 1));
  await writeFile(resolve(root, "rows.dat"), Buffer.from([1, 0, 2]));
  const { fingerprint, scan } = await scanned(root, new RepositoryScanObservations(justWritten));
  const asked: string[] = [];
  const holds = await repositoryScanFingerprintHolds(
    fingerprint!,
    (path, bytes) => {
      asked.push(path);
      return bytesOf(scan)(path, bytes);
    },
    new RepositoryScanObservations(justWritten),
  );
  expect(holds).toBe(true);
  expect(asked.sort()).toEqual(["README.md", "docs/guide.md", "rows.dat"]);
});

it("reads no further group of racy files once it is aborted", async () => {
  const { fingerprint, scan } = await scannedInGroups();
  const reason = new Error("stopped");
  const controller = new AbortController();
  const compared = new Set<string>();

  await expect(
    repositoryScanFingerprintHolds(
      fingerprint!,
      (path, bytes) => {
        compared.add(path);
        controller.abort(reason);
        return bytesOf(scan)(path, bytes);
      },
      new RepositoryScanObservations(justWritten),
      controller.signal,
    ),
  ).rejects.toBe(reason);

  expect(compared.size).toBeGreaterThan(0);
  expect(compared.size).toBeLessThan(fingerprint!.files.size / 2);
});

it.each([
  ["one stat", (all: RepositoryScanObservations, path: string) => all.stat(path)],
  [
    "every stat",
    async (all: RepositoryScanObservations, path: string) => (await all.everyStat([path]))[0]!,
  ],
])("takes the time of %s before it, so a write at that moment is recent", async (_name, stat) => {
  const root = await repository();
  const guide = resolve(root, "docs/guide.md");
  // Past the racy window of the fixture's own writes; a stat taken first sees none of them as recent.
  const moment = settled();
  // The guide is written at the moment the clock is read.
  const writingClock = () => {
    writeFileSync(guide, "# Guide\n\nWritten while observed.\n");
    utimesSync(guide, moment / 1000, moment / 1000);
    return moment;
  };

  const observed = await stat(new RepositoryScanObservations(writingClock), guide);

  expect(fileStampRacy(observed.stats, observed.observedAtMilliseconds)).toBe(true);
});

it("keeps a listing it observed and observes again one that failed", async () => {
  const root = await repository();
  const observations = new RepositoryScanObservations(Date.now);
  const docs = resolve(root, "docs");
  const listed = await observations.listing(docs);
  await writeFile(resolve(docs, "later.md"), "# Later\n");
  await expect(observations.listing(resolve(root, "missing"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await mkdir(resolve(root, "missing"));

  expect(await observations.listing(docs)).toBe(listed);
  expect(listed.map((entry) => entry.name)).toEqual(["guide.md"]);
  expect(await observations.listing(resolve(root, "missing"))).toEqual([]);
});

it("keeps the default Git opening but not one an injected observer makes", async () => {
  const root = await repository();
  const observations = new RepositoryScanObservations(Date.now);
  const observeRevision = vi.fn(async () => ({
    status: "unavailable" as const,
    reason: "git_head_unavailable" as const,
  }));

  const first = await observations.opening(root, {});
  const second = await observations.opening(root, {});
  await observations.opening(root, { observeRevision });
  await observations.opening(root, { observeRevision });

  expect(second).toBe(first);
  expect(await second.observeIgnoredPaths()).toBe(await first.observeIgnoredPaths());
  expect(observeRevision).toHaveBeenCalledTimes(2);
});

it("observes many paths in their order and keeps them for the scan that follows", async () => {
  const root = await repository();
  const observations = new RepositoryScanObservations(settled);
  const files = [resolve(root, "docs/guide.md"), resolve(root, "README.md")];
  const first = await observations.stat(files[1]!);

  const every = await observations.everyStat(files);
  const [listed] = await observations.everyListing([resolve(root, "docs")]);

  expect(every[1]).toBe(first);
  expect(await observations.stat(files[0]!)).toBe(every[0]);
  expect(every[0]!.stats).toEqual(
    (await new RepositoryScanObservations(settled).stat(files[0]!)).stats,
  );
  expect(await observations.listing(resolve(root, "docs"))).toBe(listed);
});

it("names which of many paths are gone and observes only those again", async () => {
  const root = await repository();
  const observations = new RepositoryScanObservations(settled);
  const guide = resolve(root, "docs/guide.md");
  const later = resolve(root, "docs/later.md");
  const under = resolve(guide, "under.md");
  expect(
    (await observations.everyStat([guide, later, under])).map((stat) => stat === null),
  ).toEqual([false, true, true]);
  expect(await observations.everyListing([later])).toEqual([null]);
  await expect(observations.everyListing([guide])).resolves.toEqual([null]);
  const kept = await observations.stat(guide);
  await writeFile(later, "# Later\n");

  const every = await observations.everyStat([guide, later]);

  expect(every[0]).toBe(kept);
  expect(every[1]!.stats.isFile()).toBe(true);
});

it("gives other work a turn and sees an abort while it observes many paths", async () => {
  const root = await repository();
  const many = Array.from({ length: 1_000 }, (_, index) => resolve(root, `docs/${index}.md`));
  for (const path of many) writeFileSync(path, "");
  let calls = 0;
  const counted = new RepositoryScanObservations(() => {
    calls += 1;
    return settled();
  });
  const controller = new AbortController();
  setImmediate(() => controller.abort(new Error("stopped")));

  await expect(counted.everyStat(many, controller.signal)).rejects.toThrow("stopped");

  expect(calls).toBeGreaterThan(0);
  expect(calls).toBeLessThan(many.length);
});

it("ends its walk before it reports a Git observation that failed or changed", async () => {
  const root = await repository();
  const first = await scanned(root, new RepositoryScanObservations(settled));
  const check = async (observeIgnoredPaths: () => Promise<never>) => {
    const observations = new RepositoryScanObservations(settled);
    const opening = await observations.opening(root, {});
    vi.spyOn(observations, "opening").mockResolvedValue({ ...opening, observeIgnoredPaths });
    let ended = false;
    const everyStat = observations.everyStat.bind(observations);
    vi.spyOn(observations, "everyStat").mockImplementation(async (...given) => {
      const every = await everyStat(...given);
      await new Promise((done) => setTimeout(done, 20));
      ended = true;
      return every;
    });
    const holds = await repositoryScanFingerprintHolds(
      first.fingerprint!,
      () => false,
      observations,
    );
    return { holds, ended };
  };

  expect(await check(() => Promise.reject(new Error("git failed")))).toEqual({
    holds: false,
    ended: true,
  });
  expect(await check(() => Promise.resolve({ identity: () => "moved" } as never))).toEqual({
    holds: false,
    ended: true,
  });
});

it("rethrows an abort instead of calling the repository changed", async () => {
  const root = await repository();
  const first = await scanned(root, new RepositoryScanObservations(settled));
  const reason = new Error("stopped");

  await expect(
    repositoryScanFingerprintHolds(
      first.fingerprint!,
      () => false,
      new RepositoryScanObservations(settled),
      AbortSignal.abort(reason),
    ),
  ).rejects.toBe(reason);
});
