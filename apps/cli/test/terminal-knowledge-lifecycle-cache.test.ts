import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { unrevisedScanInputsDigest } from "@lervo/repository-knowledge";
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

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("terminal knowledge lifecycle cache", () => {
  it("gives a gate only the entry of its own moment that rested on no evidence (ADR-1177)", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-terminal-knowledge-cache-"));
    roots.push(root);
    const issues = [{ code: "document_normalization_pending", command: "lervo migrate knowledge" }];
    await writeTerminalKnowledgeLifecycleCache({
      root,
      moment,
      evidenceAsked: false,
      issues,
    });

    await expect(
      readTerminalKnowledgeLifecycleGates({
        root,
        moment,
      }),
    ).resolves.toEqual(issues);
    await expect(
      readTerminalKnowledgeLifecycleGates({
        root,
        moment: { ...moment, repositoryRevision: `sha256:${"b".repeat(64)}` },
      }),
    ).resolves.toBeNull();
    // An entry that rested on the events of its time answers no gate, nor does one of an earlier
    // release, which does not say whether it did.
    await writeTerminalKnowledgeLifecycleCache({ root, moment, evidenceAsked: true, issues });
    const path = resolve(root, ".lervo/state/terminal-integration/knowledge-lifecycle-cache.json");
    const { evidenceAsked, ...unsaid } = JSON.parse(await readFile(path, "utf8"));
    expect(evidenceAsked).toBe(true);
    for (const entry of [{ ...unsaid, evidenceAsked }, unsaid]) {
      await writeFile(path, `${JSON.stringify(entry)}\n`);
      await expect(readTerminalKnowledgeLifecycleGates({ root, moment })).resolves.toBeNull();
      await expect(readTerminalKnowledgeLifecycleCacheEntry({ root, moment })).resolves.toBeNull();
      await expect(
        readRecordedKnowledgeLifecycle({ root, repository: captured }),
      ).resolves.toMatchObject({ issues, current: true });
    }
  });

  it("gives a report the recorded entry whatever it was built from, and says when it is earlier", async () => {
    // An entry that rested on the execution events may have been outrun by a later event; a report
    // cannot read them without the traversal it exists to avoid (pli_cbab9134), and a busy repository's revision moves many times an hour (ADR-0923).
    const root = await mkdtemp(resolve(tmpdir(), "lervo-terminal-knowledge-cache-"));
    roots.push(root);
    const issues = [{ code: "document_normalization_pending", command: "lervo migrate knowledge" }];
    await expect(
      readRecordedKnowledgeLifecycle({ root, repository: captured }),
    ).resolves.toBeNull();
    await writeTerminalKnowledgeLifecycleCache({
      root,
      moment,
      evidenceAsked: true,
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
    const issues = [{ code: "repository_knowledge_ready", command: "lervo migrate knowledge" }];
    await writeTerminalKnowledgeLifecycleCache({
      root,
      moment,
      evidenceAsked: false,
      issues,
    });

    await expect(
      readTerminalKnowledgeLifecycleGates({
        root,
        moment,
      }),
    ).resolves.toEqual(issues);

    await writeFile(resolve(current, "source-units.json"), '{"snapshotId":"two"}\n');
    await expect(
      readTerminalKnowledgeLifecycleGates({
        root,
        moment,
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
      ...{ root, moment, evidenceAsked: false, issues: [] },
    });
    const recorded = () => readRecordedKnowledgeLifecycle({ root, repository: captured });
    await expect(recorded()).resolves.toMatchObject({ current: true });
    await manifest("two");
    await expect(recorded()).resolves.toMatchObject({ current: false });
  });
});
