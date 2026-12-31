import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  unrevisedScanInputsDigest,
  type RepositorySupplementalSource,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  readRecordedKnowledgeLifecycle,
  readTerminalKnowledgeLifecycleGates,
  readTerminalKnowledgeLifecycleCacheEntry,
  writeTerminalKnowledgeLifecycleCache,
} from "../src/terminal-knowledge-lifecycle-cache.js";

const roots: string[] = [];
const revision = `sha256:${"a".repeat(64)}`;
const captured = { revision, head: null, leftOut: { paths: [], ignored: [] } };
const moment = {
  repositoryRevision: revision,
  head: null,
  unrevisedInputs: { digest: await unrevisedScanInputsDigest(tmpdir(), captured.leftOut) },
};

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
      moment,
      supplementalSources,
      issues,
    });

    await expect(
      readTerminalKnowledgeLifecycleGates({
        root,
        moment,
        supplementalSources,
      }),
    ).resolves.toEqual(issues);
    await expect(
      readTerminalKnowledgeLifecycleGates({
        root,
        moment: { ...moment, repositoryRevision: `sha256:${"b".repeat(64)}` },
        supplementalSources,
      }),
    ).resolves.toBeNull();
    await expect(
      readTerminalKnowledgeLifecycleGates({
        root,
        moment,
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
      readRecordedKnowledgeLifecycle({ root, repository: captured }),
    ).resolves.toBeNull();
    await writeTerminalKnowledgeLifecycleCache({
      root,
      moment,
      supplementalSources: [source("passed"), source("failed")],
      issues,
    });
    await expect(readRecordedKnowledgeLifecycle({ root, repository: captured })).resolves.toEqual({
      issues,
      advisories: [],
      recordedAt: expect.any(Date),
      current: true,
    });
    await expect(
      readRecordedKnowledgeLifecycle({
        root,
        repository: { ...captured, revision: `sha256:${"b".repeat(64)}` },
      }),
    ).resolves.toMatchObject({ issues, current: false });
    // The gates still match exactly.
    await expect(
      readTerminalKnowledgeLifecycleCacheEntry({
        root,
        moment,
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
      moment,
      supplementalSources,
      issues,
    });

    await expect(
      readTerminalKnowledgeLifecycleGates({
        root,
        moment,
        supplementalSources,
      }),
    ).resolves.toEqual(issues);

    await writeFile(resolve(current, "source-units.json"), '{"snapshotId":"two"}\n');
    await expect(
      readTerminalKnowledgeLifecycleGates({
        root,
        moment,
        supplementalSources,
      }),
    ).resolves.toBeNull();

    const stored = await readFile(
      resolve(root, ".lervo/state/terminal-integration/knowledge-lifecycle-cache.json"),
      "utf8",
    );
    expect(stored).not.toContain("snapshotId");
  });

  it("records for a repository whose generation manifest is large, and sees it change", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-terminal-knowledge-cache-"));
    roots.push(root);
    const manifests = resolve(root, ".lervo/state/knowledge/current/structural/manifests");
    await mkdir(manifests, { recursive: true });
    const manifest = (end: string) =>
      writeFile(resolve(manifests, "current.json"), `"${"a".repeat(2 * 1024 * 1024)}${end}"\n`);
    await manifest("one");
    await writeTerminalKnowledgeLifecycleCache({
      ...{ root, moment, supplementalSources: [], issues: [] },
    });
    const recorded = () => readRecordedKnowledgeLifecycle({ root, repository: captured });
    await expect(recorded()).resolves.toMatchObject({ current: true });
    await manifest("two");
    await expect(recorded()).resolves.toMatchObject({ current: false });
  });
});
