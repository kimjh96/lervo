import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import { knowledgeStoreDirectory, openKnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256, withPolicyKnowledgeAuthority } from "@lervo/repository-knowledge";
import { watchFiles } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import { runCoreLinkProjectCommand } from "../src/core-link-project-commands.js";

import {
  knowledgeEmptyHostSources,
  repositoryKnowledgeEmptyHost,
} from "../src/repository-knowledge-empty-host.js";

const repositoryPolicy = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../.lervo/knowledge/policy.yaml",
);
const PROJECT = "prj_empty_host";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A real project whose policy moved its knowledge to the store, with a Lervo home of its own. */
async function movedProject() {
  const state = await mkdtemp(join(tmpdir(), "lervo-empty-host-state-"));
  const previous = process.env.LERVO_USER_STATE_DIRECTORY;
  process.env.LERVO_USER_STATE_DIRECTORY = state;
  cleanups.push(() => rm(state, { recursive: true, force: true }));
  cleanups.push(() => {
    if (previous === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
    else process.env.LERVO_USER_STATE_DIRECTORY = previous;
  });
  await runCoreLinkProjectCommand("projects.location", { path: join(state, "projects") });
  const added = (await runCoreLinkProjectCommand("project.add", {
    source: "new",
    name: "Moved",
  })) as { projectId: string; root: string };
  const policy = join(added.root, ".lervo/knowledge/policy.yaml");
  await writeFile(policy, withPolicyKnowledgeAuthority(await readFile(policy, "utf8"), "store"));
  return { ...added, home: state };
}

/** Lets a burst of file events arrive. */
const settle = () => new Promise((done) => setTimeout(done, 400));

/** A checkout whose policy names `authority`, or has none, and a Lervo home of its own. */
async function host(authority?: "repository" | "store" | "unreadable") {
  const directory = await mkdtemp(join(tmpdir(), "lervo-empty-host-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, "checkout");
  const home = join(directory, "home");
  await mkdir(join(root, ".lervo/knowledge"), { recursive: true });
  // The repository's own policy may already name an authority; the fixture sets its own.
  const base = (await readFile(repositoryPolicy, "utf8")).replace(
    /^knowledge:\n(?:[ \t]+.*\n?)*/mu,
    "",
  );
  if (authority === "unreadable")
    await writeFile(join(root, ".lervo/knowledge/policy.yaml"), "schemaVersion: [\n");
  else if (authority !== undefined)
    await writeFile(
      join(root, ".lervo/knowledge/policy.yaml"),
      // This repository's own policy may name an authority already, as it does once it moved.
      withPolicyKnowledgeAuthority(base, authority),
    );
  return { root, home };
}

describe("whether a host has none of a repository's knowledge", () => {
  it("is false while the repository keeps its knowledge, with or without a policy", async () => {
    const bare = await host();
    expect(await repositoryKnowledgeEmptyHost(PROJECT, bare.root, bare.home)).toBe(false);
    const kept = await host("repository");
    expect(await repositoryKnowledgeEmptyHost(PROJECT, kept.root, kept.home)).toBe(false);
  });

  it("is true for a moved repository on a host that never created its store", async () => {
    const fresh = await host("store");
    expect(await repositoryKnowledgeEmptyHost(PROJECT, fresh.root, fresh.home)).toBe(true);
    // Asking never creates the store.
    await expect(readFile(knowledgeStoreDirectory(PROJECT, fresh.home))).rejects.toThrow();
  });

  it("says nothing when the policy or the store cannot be read", async () => {
    const broken = await host("unreadable");
    expect(await repositoryKnowledgeEmptyHost(PROJECT, broken.root, broken.home)).toBeNull();
    // A store exists, but the checkout has no project to open it with.
    const orphan = await host("store");
    const store = knowledgeStoreDirectory(PROJECT, orphan.home);
    await mkdir(store, { recursive: true });
    await writeFile(join(store, "events.sqlite"), "");
    expect(await repositoryKnowledgeEmptyHost(PROJECT, orphan.root, orphan.home)).toBeNull();
  });

  it("reads a real store: empty until a migration for the project is recorded", async () => {
    const { projectId, root, home } = await movedProject();
    expect(await repositoryKnowledgeEmptyHost(projectId, root, home)).toBe(true);
    // The store exists now, as after a knowledge resident opened it, but holds no migration.
    const storage = await openKnowledgeStoreStorage(root, { home });
    await storage.close();
    expect(await repositoryKnowledgeEmptyHost(projectId, root, home)).toBe(true);

    // A writer that activated the store's events (schema 20), as `lervo upgrade` does.
    const opened = await openKnowledgeStoreStorage(root, {
      home,
      backends: {
        openEventStore: (options) =>
          SQLiteEventStore.open({ ...options, writableEventSchemaVersion: 20 }),
        openArtifactStore: (directory) => FileSystemCas.open(directory),
      },
    });
    const writer = { ...opened, writableEventSchemaVersion: 20 as const };
    try {
      const occurredAt = new Date(0).toISOString();
      writer.events.append({
        eventId: "evt_knowledgeplanned001",
        projectId: writer.manifest.projectId,
        runId: "run_knowledgeplanned01",
        sessionId: "ses_knowledgeplanned01",
        type: "knowledge.migration.recorded",
        schemaVersion: 20,
        occurredAt,
        actor: { kind: "system" },
        policyVersion: sha256("lervo.test.empty-host.v1"),
        payload: {
          projectId: writer.manifest.projectId,
          repositoryId: writer.manifest.projectId,
          planId: `kmp_${"0".repeat(24)}`,
          phase: "planned",
          itemCount: 0,
          planDigest: `sha256:${"0".repeat(64)}`,
          storeVersion: 0,
          occurredAt,
        },
      });
    } finally {
      await writer.close();
    }
    expect(await repositoryKnowledgeEmptyHost(projectId, root, home)).toBe(false);
    // The store's record answers without the checkout's policy, which may predate the move.
    await writeFile(join(root, ".lervo/knowledge/policy.yaml"), "schemaVersion: [\n");
    expect(await repositoryKnowledgeEmptyHost(projectId, root, home)).toBe(false);
  });

  it(
    "touches none of the files it watches when it reads a store again",
    { timeout: 30_000 },
    async () => {
      const { projectId, root, home } = await movedProject();
      const storage = await openKnowledgeStoreStorage(root, { home });
      await storage.close();
      // The first read may create the reader's shared-memory file; the watch starts after it.
      expect(await repositoryKnowledgeEmptyHost(projectId, root, home)).toBe(true);
      await settle();
      let events = 0;
      const watch = watchFiles(knowledgeEmptyHostSources(projectId, root, home), () => {
        events += 1;
      });
      cleanups.push(() => watch.stop());
      await settle();
      events = 0;
      for (let read = 0; read < 3; read += 1)
        expect(await repositoryKnowledgeEmptyHost(projectId, root, home)).toBe(true);
      await settle();
      expect(events).toBe(0);
    },
  );

  it("watches the policy and the store's event files", () => {
    expect(knowledgeEmptyHostSources(PROJECT, "/work/app", "/home")).toEqual([
      "/work/app/.lervo/knowledge/policy.yaml",
      "/home/knowledge/prj_empty_host/events.sqlite",
      "/home/knowledge/prj_empty_host/events.sqlite-wal",
    ]);
  });
});
