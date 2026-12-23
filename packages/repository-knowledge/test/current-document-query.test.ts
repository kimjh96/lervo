import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  RepositoryKnowledgeQueryIndex,
} from "../src/index.js";
import * as publicationFiles from "../src/repository-publication-files.js";

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** Moves the clock past the racy window, so that stamps vouch for bytes and caches are reused. */
function pastRacyWindow() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(vi.getRealSystemTime() + 5_000);
}

async function write(root: string, path: string, content: string | Uint8Array) {
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  await writeFile(resolve(root, path), content);
}

/** A repository with one document registered by a build, or with none built at all. */
async function repository(options: { built: boolean }) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-current-documents-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_currentdocs" }));
  await write(root, "docs/first.md", "# First\n\nAmberconcept readiness.\n");
  if (options.built)
    await applyKnowledgeMigrationPlan(
      await createKnowledgeMigrationPlan({ repositoryRoot: root }),
      new Date("2026-12-01T00:00:00Z"),
      () => undefined,
    );
  return root;
}

async function ask(root: string, query: string, preparationCache: "reuse" | "disabled" = "reuse") {
  const index = await RepositoryKnowledgeQueryIndex.prepare({
    repositoryRoot: root,
    preparationCache,
  });
  return index.query({ query });
}

/** What a reusing preparation answers, checked against one that reuses nothing. */
async function asked(root: string, query: string) {
  const result = await ask(root, query);
  expect(result).toEqual(await ask(root, query, "disabled"));
  return result;
}

const userPaths = (result: Awaited<ReturnType<typeof ask>>) =>
  result.hits.filter(({ ownership }) => ownership === "user").map(({ path }) => path);

async function limitFiles(root: string, maxFileBytes: number) {
  const path = resolve(root, ".lervo/knowledge/policy.yaml");
  const policy = parse(await readFile(path, "utf8")) as { limits: { maxFileBytes: number } };
  policy.limits.maxFileBytes = maxFileBytes;
  await writeFile(path, stringify(policy));
}

describe("a query searches the current documents (ADR-0906)", () => {
  it("finds a document written after the last build, with its own title and as current", async () => {
    const root = await repository({ built: true });
    await write(root, "docs/later.md", "# Later decision\n\nCobaltconcept governs retries.\n");
    const result = await asked(root, "cobaltconcept retries");
    expect(result.hits[0]).toMatchObject({
      path: "docs/later.md",
      title: "Later decision",
      ownership: "user",
      freshness: "current",
      assurance: "unreviewed",
    });
    expect(result.unsearchedDocuments).toEqual([]);
  });

  it("gives an unregistered document the identity a build gives it", async () => {
    const root = await repository({ built: false });
    const before = (await asked(root, "amberconcept")).hits.find(
      ({ path }) => path === "docs/first.md",
    );
    await applyKnowledgeMigrationPlan(
      await createKnowledgeMigrationPlan({ repositoryRoot: root }),
      new Date("2026-12-01T00:00:00Z"),
      () => undefined,
    );
    const after = (await asked(root, "amberconcept")).hits.find(
      ({ path }) => path === "docs/first.md",
    );
    expect(before).toBeDefined();
    expect(after).toMatchObject({ conceptId: before!.conceptId, title: before!.title });
  });

  it("follows edits, moves, and removals of unregistered documents through its caches", async () => {
    const root = await repository({ built: true });
    await write(root, "docs/later.md", "# Later\n\nCobaltconcept one.\n");
    pastRacyWindow();
    expect(userPaths(await asked(root, "cobaltconcept"))).toEqual(["docs/later.md"]);

    await write(root, "docs/later.md", "# Renamed title\n\nVioletconcept two.\n");
    pastRacyWindow();
    expect((await asked(root, "violetconcept")).hits[0]).toMatchObject({
      path: "docs/later.md",
      title: "Renamed title",
    });
    expect(userPaths(await asked(root, "cobaltconcept"))).toEqual([]);

    await rename(resolve(root, "docs/later.md"), resolve(root, "docs/moved.md"));
    pastRacyWindow();
    expect(userPaths(await asked(root, "violetconcept"))).toEqual(["docs/moved.md"]);

    await rm(resolve(root, "docs/moved.md"));
    pastRacyWindow();
    expect(userPaths(await asked(root, "violetconcept"))).toEqual([]);
  });

  it("titles a registered document from its current text, not from its last build", async () => {
    const root = await repository({ built: true });
    await write(root, "docs/first.md", "# Rewritten heading\n\nAmberconcept readiness.\n");
    expect(
      (await asked(root, "amberconcept")).hits.find(({ path }) => path === "docs/first.md"),
    ).toMatchObject({ title: "Rewritten heading" });
  });

  it("does not read unregistered documents again when nothing changed", async () => {
    const root = await repository({ built: true });
    await write(root, "docs/later.md", "# Later\n\nCobaltconcept one.\n");
    pastRacyWindow();
    const first = await ask(root, "cobaltconcept");
    // One changed file takes the preparation past its witness, to the kept reads.
    await write(root, "docs/other.md", "# Other\n\nUnrelated.\n");
    pastRacyWindow();
    const read = vi.spyOn(publicationFiles, "readSafePublication");
    const second = await ask(root, "cobaltconcept");
    const documents = read.mock.calls.map(([, path]) => path).filter((path) => /later/u.test(path));
    expect(documents).toEqual([]);
    expect(userPaths(second)).toEqual(userPaths(first));
  });

  it("searches a document larger than context preparation reads", async () => {
    const root = await repository({ built: true });
    const filler = "Ordinary sentence about nothing in particular.\n".repeat(3_000);
    await write(root, "docs/log.md", `# Log\n\n${filler}\nCobaltconcept closes the log.\n`);
    const result = await asked(root, "cobaltconcept");
    expect(userPaths(result)).toEqual(["docs/log.md"]);
    expect(result.hits[0]!.byteCount).toBeGreaterThan(128 * 1024);
  });

  it("names every document it could not search, with the reason", async () => {
    const root = await repository({ built: true });
    await limitFiles(root, 4_096);
    await write(root, "docs/huge.md", `# Huge\n\n${"word ".repeat(1_000)}`);
    await write(root, "docs/invalid.md", Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]));
    const result = await asked(root, "amberconcept");
    expect(result.unsearchedDocuments).toEqual([
      { reason: "file_size_limit", count: 1, paths: ["docs/huge.md"] },
      { reason: "invalid_utf8", count: 1, paths: ["docs/invalid.md"] },
    ]);
  });

  it("gives the scan's reason for a registered document that outgrew the file limit", async () => {
    const root = await repository({ built: true });
    await limitFiles(root, 4_096);
    await write(root, "docs/first.md", `# First\n\n${"amberconcept ".repeat(1_000)}`);
    expect((await asked(root, "amberconcept")).unsearchedDocuments).toEqual([
      { reason: "file_size_limit", count: 1, paths: ["docs/first.md"] },
    ]);
  });

  it("names a document whose read failed and reads it again on the next query", async () => {
    const root = await repository({ built: true });
    await write(root, "docs/later.md", "# Later\n\nCobaltconcept one.\n");
    pastRacyWindow();
    const readSafely = publicationFiles.readSafePublication;
    const read = vi
      .spyOn(publicationFiles, "readSafePublication")
      .mockImplementation(async (...args) =>
        args[1] === "docs/later.md" ? null : readSafely(...args),
      );
    const failed = await ask(root, "cobaltconcept");
    expect(userPaths(failed)).toEqual([]);
    expect(failed.unsearchedDocuments).toEqual([
      { reason: "unreadable", count: 1, paths: ["docs/later.md"] },
    ]);
    read.mockRestore();
    const next = await ask(root, "cobaltconcept");
    expect(userPaths(next)).toEqual(["docs/later.md"]);
    expect(next.unsearchedDocuments).toEqual([]);
  });
});
