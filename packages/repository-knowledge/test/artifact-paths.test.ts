import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  defaultRepositoryKnowledgePolicy,
  inventoryKnowledgeArtifactPaths,
  listKnowledgeArtifactPaths,
  scanRepositoryKnowledge,
} from "../src/index.js";

const roots: string[] = [];

async function temporaryRepository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-artifact-paths-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("knowledge filesystem metadata", () => {
  it("ignores regular Finder and AppleDouble files in artifact registries", async () => {
    const root = await temporaryRepository();
    const directory = ".lervo/knowledge/concepts";
    const shard = resolve(root, directory, "aa");
    await mkdir(shard, { recursive: true });
    await writeFile(resolve(root, directory, "._aa"), "sidecar");
    await writeFile(resolve(root, directory, ".DS_Store"), "finder");
    await writeFile(resolve(shard, "._concept_aaaaaaaaaaaaaaaaaaaaaaaa.yaml"), "sidecar");
    await writeFile(resolve(shard, "concept_aaaaaaaaaaaaaaaaaaaaaaaa.yaml"), "schemaVersion: 1\n");

    await expect(
      listKnowledgeArtifactPaths({ root, directory, extension: "yaml", maximumFiles: 10 }),
    ).resolves.toEqual([".lervo/knowledge/concepts/aa/concept_aaaaaaaaaaaaaaaaaaaaaaaa.yaml"]);
  });

  it("does not let a metadata-shaped symbolic link bypass registry safety", async () => {
    const root = await temporaryRepository();
    const directory = ".lervo/knowledge/concepts";
    await mkdir(resolve(root, directory), { recursive: true });
    await writeFile(resolve(root, "outside"), "target");
    await symlink(resolve(root, "outside"), resolve(root, directory, "._outside"));

    await expect(
      listKnowledgeArtifactPaths({ root, directory, extension: "yaml", maximumFiles: 10 }),
    ).rejects.toMatchObject({ code: "knowledge_source_unsafe" });
  });

  it("keeps filesystem metadata out of repository source inventories", async () => {
    const root = await temporaryRepository();
    await writeFile(resolve(root, "README.md"), "# Repository\n");
    await writeFile(resolve(root, "._README.md"), "sidecar");
    await writeFile(resolve(root, ".DS_Store"), "finder");

    const scan = await scanRepositoryKnowledge({
      repositoryRoot: root,
      projectId: "prj_metadatafixture",
      policy: defaultRepositoryKnowledgePolicy,
      observeRevision: async () => ({
        status: "observed",
        content: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n",
      }),
    });

    const paths = scan.sources.map((source) => source.path);
    expect(paths).toContain("README.md");
    expect(paths).not.toContain("._README.md");
    expect(paths).not.toContain(".DS_Store");
  });

  it("does not descend into nested Git working trees", async () => {
    const root = await temporaryRepository();
    await writeFile(resolve(root, "README.md"), "# Repository\n");
    await mkdir(resolve(root, ".claude/worktrees/agent/docs"), { recursive: true });
    await writeFile(
      resolve(root, ".claude/worktrees/agent/.git"),
      "gitdir: ../../../.git/worktrees/agent\n",
    );
    await writeFile(resolve(root, ".claude/worktrees/agent/docs/copy.md"), "# Copy\n");
    await mkdir(resolve(root, "vendor-clone/.git"), { recursive: true });
    await writeFile(resolve(root, "vendor-clone/notes.md"), "# Notes\n");

    const scan = await scanRepositoryKnowledge({
      repositoryRoot: root,
      projectId: "prj_metadatafixture",
      policy: defaultRepositoryKnowledgePolicy,
      observeRevision: async () => ({
        status: "observed",
        content: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n",
      }),
    });

    const paths = scan.sources.map((source) => source.path);
    expect(paths).toContain("README.md");
    expect(paths.some((path) => path.startsWith(".claude/worktrees/"))).toBe(false);
    expect(paths.some((path) => path.startsWith("vendor-clone/"))).toBe(false);
  });
});

describe("holding one registry entry (ADR-0713)", () => {
  it("lists every safe artifact and holds a link, a stray entry, and a misplaced file by path", async () => {
    const root = await temporaryRepository();
    const directory = ".lervo/knowledge/concepts";
    await mkdir(resolve(root, directory, "aa"), { recursive: true });
    await mkdir(resolve(root, directory, "bb"), { recursive: true });
    await writeFile(resolve(root, directory, "aa/concept_aaaaaaaaaaaaaaaaaaaaaaaa.yaml"), "a\n");
    await writeFile(resolve(root, directory, "bb/concept_aaaaaaaaaaaaaaaaaaaaaaab.yaml"), "b\n");
    await writeFile(resolve(root, directory, "notes.txt"), "stray\n");
    await writeFile(resolve(root, directory, "aa/not-an-id.yaml"), "x\n");
    await writeFile(resolve(root, "outside.yaml"), "outside\n");
    await symlink(resolve(root, "outside.yaml"), resolve(root, directory, "concept_cc.yaml"));
    await expect(
      inventoryKnowledgeArtifactPaths({ root, directory, extension: "yaml", maximumFiles: 10 }),
    ).resolves.toEqual({
      paths: [`${directory}/aa/concept_aaaaaaaaaaaaaaaaaaaaaaaa.yaml`],
      held: [
        { path: `${directory}/aa/not-an-id.yaml`, reason: "an unsupported entry" },
        {
          path: `${directory}/bb/concept_aaaaaaaaaaaaaaaaaaaaaaab.yaml`,
          reason: "stored in the wrong shard",
        },
        { path: `${directory}/concept_cc.yaml`, reason: "a symbolic link" },
        { path: `${directory}/notes.txt`, reason: "an unsupported entry" },
      ],
    });
    // A reader that needs every entry still refuses the registry as a whole.
    await expect(
      listKnowledgeArtifactPaths({ root, directory, extension: "yaml", maximumFiles: 10 }),
    ).rejects.toMatchObject({ code: "knowledge_source_unsafe" });
  });
});
