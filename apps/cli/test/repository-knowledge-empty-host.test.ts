import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { knowledgeStoreDirectory } from "@lervo/project-storage";
import { afterEach, describe, expect, it } from "vitest";

import {
  knowledgeEmptyHostSources,
  repositoryKnowledgeEmptyHost,
} from "../src/repository-knowledge-empty-host.js";

const repositoryPolicy = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../.lervo/knowledge/policy.yaml",
);
const PROJECT = "prj_empty_host";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** A checkout whose policy names `authority`, or has none, and a Lervo home of its own. */
async function host(authority?: "repository" | "store" | "unreadable") {
  const directory = await mkdtemp(join(tmpdir(), "lervo-empty-host-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, "checkout");
  const home = join(directory, "home");
  await mkdir(join(root, ".lervo/knowledge"), { recursive: true });
  const base = await readFile(repositoryPolicy, "utf8");
  if (authority === "unreadable")
    await writeFile(join(root, ".lervo/knowledge/policy.yaml"), "schemaVersion: [\n");
  else if (authority !== undefined)
    await writeFile(
      join(root, ".lervo/knowledge/policy.yaml"),
      `${base}knowledge:\n  authority: ${authority}\n`,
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

  it("watches the policy and the store's event files", () => {
    expect(knowledgeEmptyHostSources(PROJECT, "/work/app", "/home")).toEqual([
      "/work/app/.lervo/knowledge/policy.yaml",
      "/home/knowledge/prj_empty_host/events.sqlite",
      "/home/knowledge/prj_empty_host/events.sqlite-wal",
    ]);
  });
});
