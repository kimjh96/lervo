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

type ScannedSources = Pick<RepositoryKnowledgeScan, "sources">;

const paths = (scan: ScannedSources) => scan.sources.map((source) => source.path);
const contentHash = (scan: ScannedSources, path: string) =>
  scan.sources.find((source) => source.path === path)?.contentHash;

it("scans with what a missed reuse check observed, and the next check sees what came after", async () => {
  const root = await repository();
  const first = await scanned(root, new RepositoryScanObservations(settled));
  await appendFile(resolve(root, "docs/guide.md"), "Second version.\n");
  const observations = new RepositoryScanObservations(settled);
  expect(await repositoryScanFingerprintHolds(first.fingerprint!, () => null, observations)).toBe(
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
  expect(await repositoryScanFingerprintHolds(second.fingerprint!, () => null, again)).toBe(false);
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

  const recent = await scanned(root, new RepositoryScanObservations(Date.now));
  const later = await scanned(root, new RepositoryScanObservations(settled));

  expect(repositoryScanFingerprintRacy(recent.fingerprint!)).toBe(true);
  expect(repositoryScanFingerprintRacy(later.fingerprint!)).toBe(false);
});

it("takes a stat's time before the stat, so a write at that moment counts as recent", async () => {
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

  const observed = await new RepositoryScanObservations(writingClock).stat(guide);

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
