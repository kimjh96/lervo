import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { unrevisedScanInputsDigest } from "@lervo/repository-knowledge";

import { inspectedMoment } from "../src/inspected-moment.js";
import {
  readRecordedKnowledgeLifecycle,
  readTerminalKnowledgeLifecycleGates,
  readTerminalKnowledgeLifecycleCacheEntry,
  writeTerminalKnowledgeLifecycleCache,
} from "../src/terminal-knowledge-lifecycle-cache.js";

const roots: string[] = [];
const revision = `sha256:${"a".repeat(64)}`;
const captured = { revision, files: {}, head: null, leftOut: { paths: [], ignored: [] } };
const moment = await inspectedMoment(tmpdir(), captured);

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("terminal knowledge lifecycle cache", () => {
  it("gives a gate only the entry of its own moment", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-terminal-knowledge-cache-"));
    roots.push(root);
    const issues = [{ code: "document_normalization_pending", command: "lervo migrate knowledge" }];
    await writeTerminalKnowledgeLifecycleCache({
      root,
      moment,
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

    // A build before ADR-1177 named what the scan reads there, and not the recorded judgments.
    const digest = await unrevisedScanInputsDigest(tmpdir(), captured.leftOut);
    const earlier = { ...moment, unrevisedInputs: { digest } };
    await writeTerminalKnowledgeLifecycleCache({ root, moment: earlier, issues });
    await expect(readTerminalKnowledgeLifecycleGates({ root, moment })).resolves.toBeNull();
  });

  it("gives a report the last recorded entry, and says when it is earlier", async () => {
    // A busy repository's revision moves many times an hour (ADR-0923).
    const root = await mkdtemp(resolve(tmpdir(), "lervo-terminal-knowledge-cache-"));
    roots.push(root);
    const issues = [{ code: "document_normalization_pending", command: "lervo migrate knowledge" }];
    await expect(
      readRecordedKnowledgeLifecycle({ root, repository: captured }),
    ).resolves.toBeNull();
    await writeTerminalKnowledgeLifecycleCache({
      root,
      moment,
      issues,
    });
    await expect(readRecordedKnowledgeLifecycle({ root, repository: captured })).resolves.toEqual({
      issues,
      advisories: [],
      recordedAt: expect.any(Date),
      current: true,
    });
    const later = { ...captured, revision: `sha256:${"b".repeat(64)}` };
    await expect(
      readRecordedKnowledgeLifecycle({ root, repository: later }),
    ).resolves.toMatchObject({ issues, current: false });
    // A command still takes only the entry of its own moment.
    await expect(
      readTerminalKnowledgeLifecycleCacheEntry({
        root,
        moment: await inspectedMoment(tmpdir(), later),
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
    const present = async () => ({ root, moment: await inspectedMoment(root, captured) });
    await writeTerminalKnowledgeLifecycleCache({ ...(await present()), issues });

    await expect(readTerminalKnowledgeLifecycleGates(await present())).resolves.toEqual(issues);

    await writeFile(resolve(current, "source-units.json"), '{"snapshotId":"two"}\n');
    await expect(readTerminalKnowledgeLifecycleGates(await present())).resolves.toBeNull();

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
    const present = await inspectedMoment(root, captured);
    await writeTerminalKnowledgeLifecycleCache({ root, moment: present, issues: [] });
    const recorded = () => readRecordedKnowledgeLifecycle({ root, repository: captured });
    await expect(recorded()).resolves.toMatchObject({ current: true });
    await manifest("two");
    await expect(recorded()).resolves.toMatchObject({ current: false });
  });
});
