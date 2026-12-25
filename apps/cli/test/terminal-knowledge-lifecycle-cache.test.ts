import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { RepositorySupplementalSource } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  readRecordedKnowledgeLifecycle,
  readTerminalKnowledgeLifecycleCache,
  readTerminalKnowledgeLifecycleCacheEntry,
  writeTerminalKnowledgeLifecycleCache,
} from "../src/terminal-knowledge-lifecycle-cache.js";

const roots: string[] = [];
const revision = `sha256:${"a".repeat(64)}`;

function source(content: string): RepositorySupplementalSource {
  return {
    path: ".lervo/events/verification-result.md",
    kind: "verification_result",
    classification: "ordinary",
    content,
    origin: "verification_event_cas",
    unitKind: "verification",
    locator: "verification:result",
    title: "Verification result",
    adapter: "test",
  };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("terminal knowledge lifecycle cache", () => {
  it("reuses only exact repository and supplemental-source coordinates", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-terminal-knowledge-cache-"));
    roots.push(root);
    const supplementalSources = [source("passed")];
    const issues = [{ code: "document_normalization_pending", command: "lervo migrate knowledge" }];
    await writeTerminalKnowledgeLifecycleCache({
      root,
      repositoryRevision: revision,
      supplementalSources,
      issues,
    });

    await expect(
      readTerminalKnowledgeLifecycleCache({
        root,
        repositoryRevision: revision,
        supplementalSources,
      }),
    ).resolves.toEqual(issues);
    await expect(
      readTerminalKnowledgeLifecycleCache({
        root,
        repositoryRevision: `sha256:${"b".repeat(64)}`,
        supplementalSources,
      }),
    ).resolves.toBeNull();
    await expect(
      readTerminalKnowledgeLifecycleCache({
        root,
        repositoryRevision: revision,
        supplementalSources: [source("failed")],
      }),
    ).resolves.toBeNull();

    const stored = await readFile(
      resolve(root, ".lervo/state/terminal-integration/knowledge-lifecycle-cache.json"),
      "utf8",
    );
    expect(stored).not.toContain("passed");
    expect(stored).not.toContain("failed");
  });

  it("gives a report the recorded entry whatever it was built from, and says when it is earlier", async () => {
    // The fresh inspection keys its entry on the execution events it read, which change with
    // every hook; a report cannot read them without the traversal it exists to avoid
    // (pli_cbab9134), and a busy repository's revision moves many times an hour (ADR-0923).
    const root = await mkdtemp(resolve(tmpdir(), "lervo-terminal-knowledge-cache-"));
    roots.push(root);
    const issues = [{ code: "document_normalization_pending", command: "lervo migrate knowledge" }];
    await expect(
      readRecordedKnowledgeLifecycle({ root, repositoryRevision: revision }),
    ).resolves.toBeNull();
    await writeTerminalKnowledgeLifecycleCache({
      root,
      repositoryRevision: revision,
      supplementalSources: [source("passed"), source("failed")],
      issues,
    });
    await expect(
      readRecordedKnowledgeLifecycle({ root, repositoryRevision: revision }),
    ).resolves.toEqual({ issues, advisories: [], recordedAt: expect.any(Date), current: true });
    await expect(
      readRecordedKnowledgeLifecycle({ root, repositoryRevision: `sha256:${"b".repeat(64)}` }),
    ).resolves.toMatchObject({ issues, current: false });
    // The gates still match exactly.
    await expect(
      readTerminalKnowledgeLifecycleCacheEntry({
        root,
        repositoryRevision: revision,
        supplementalSources: [],
      }),
    ).resolves.toBeNull();
  });

  it("invalidates when the current knowledge projection changes", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-terminal-knowledge-cache-"));
    roots.push(root);
    const current = resolve(root, ".lervo/state/knowledge/current");
    const manifestDirectory = resolve(current, "structural/manifests");
    await mkdir(manifestDirectory, { recursive: true });
    await writeFile(resolve(current, "source-units.json"), '{"snapshotId":"one"}\n');
    await writeFile(resolve(manifestDirectory, "current.json"), '{"generation":1}\n');
    const supplementalSources = [source("passed")];
    const issues = [{ code: "repository_knowledge_ready", command: "lervo migrate knowledge" }];
    await writeTerminalKnowledgeLifecycleCache({
      root,
      repositoryRevision: revision,
      supplementalSources,
      issues,
    });

    await expect(
      readTerminalKnowledgeLifecycleCache({
        root,
        repositoryRevision: revision,
        supplementalSources,
      }),
    ).resolves.toEqual(issues);

    await writeFile(resolve(current, "source-units.json"), '{"snapshotId":"two"}\n');
    await expect(
      readTerminalKnowledgeLifecycleCache({
        root,
        repositoryRevision: revision,
        supplementalSources,
      }),
    ).resolves.toBeNull();

    const stored = await readFile(
      resolve(root, ".lervo/state/terminal-integration/knowledge-lifecycle-cache.json"),
      "utf8",
    );
    expect(stored).not.toContain("snapshotId");
  });
});
