import { execFile } from "node:child_process";
import { chmod, readFile, rm, utimes } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { lervoRelativePaths } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";

import { shardedKnowledgeArtifactPath } from "../src/artifact-paths.js";
import * as conceptFiles from "../src/concept-registry-read.js";
import { CorpusReadObserver } from "../src/corpus-read-observer.js";
import { UNVOUCHED_STAMP } from "../src/file-stamp.js";
import { sha256, stableId } from "../src/integrity.js";
import { loadRepositoryKnowledgePolicy, REPOSITORY_KNOWLEDGE_POLICY_PATH } from "../src/policy.js";
import { repositoryKnowledgePublicationSnapshotId } from "../src/publication-snapshot.js";
import * as queryPublications from "../src/query-publications.js";
import type { PreparedCorpusReads } from "../src/query-read-observation.js";
import { generatedKnowledgePaths } from "../src/repository-publication-files.js";
import { scanRepositoryKnowledge } from "../src/scanner.js";
import * as fileSource from "../src/scanner-file-source.js";
import { loadStoredConcepts } from "../src/store-reader.js";
import { structuralBundleDirectory } from "../src/structural-projection.js";
import {
  atLastChangeOf,
  code,
  edit,
  keptWitness,
  pastRacyWindow,
  patchedAsWhole,
  prepared,
  projectId,
  put,
  removeRepositories,
  repository,
  reused,
  runtime,
  witnessOfFullPreparation,
} from "./patched-corpus-fixture.js";

afterEach(removeRepositories);

const DERIVED = "docs/specifications/derived.md";
const CAME = "docs/specifications/came.md";
/** A name that a secret may have, so the scan does not read the file. */
const NAMED = "docs/specifications/credentials.md";
const IMAGE = "docs/specifications/shot.png";
const README = "README.md";
const INDEX = "docs/knowledge/index.md";
const LAYOUT = lervoRelativePaths.knowledgeDocumentLayout;

type Change = (root: string) => Promise<unknown>;

/** The file that registers the document at `path`. */
async function registrationOf(root: string, path: string): Promise<string> {
  const concepts = await loadStoredConcepts(root);
  return concepts.find(({ value }) => value?.path === path)!.file;
}

/** Changes a stored YAML file by its value. */
const change = <T>(root: string, path: string, by: (value: T) => void) =>
  edit(root, path, (text) => {
    const value = parse(text) as T;
    by(value);
    return stringify(value);
  });

const changeRegistration = async (root: string, path: string, now: Record<string, unknown>) =>
  change<object>(root, await registrationOf(root, path), (value) => Object.assign(value, now));

const scanned = async (root: string) =>
  scanRepositoryKnowledge({
    repositoryRoot: root,
    projectId,
    policy: await loadRepositoryKnowledgePolicy(root),
    generatedPaths: await generatedKnowledgePaths(root),
  });

/** What a claim or a relation rests on: the file at `path` as it is now. */
async function evidenceOf(root: string, path: string) {
  const scan = await scanned(root);
  const { sourceId } = scan.sources.find((source) => source.path === path)!;
  const unit = scan.units.find((held) => held.sourceId === sourceId && held.unitKind === "file")!;
  return {
    evidenceUnitVersionIds: [unit.unitVersionId],
    evidenceUnitIds: [unit.unitId],
    assurance: "human_reviewed",
    freshness: "current",
    reviewId: "review_cited",
  };
}

async function conceptIdOf(root: string, path: string): Promise<string> {
  const { value } = (await loadStoredConcepts(root)).find((stored) => stored.value?.path === path)!;
  return value!.conceptId;
}

const CLAIM = stableId("claim", "cited");
const CLAIM_FILE = shardedKnowledgeArtifactPath(".lervo/knowledge/claims", CLAIM, "yaml");
const RELATION = stableId("relation", "cited");
const RELATION_FILE = shardedKnowledgeArtifactPath(".lervo/knowledge/relations", RELATION, "yaml");

async function claim(root: string, evidence: object = {}) {
  const statement = "Ochrepatch rests on the clock.";
  const value = {
    schemaVersion: 1,
    claimId: CLAIM,
    conceptId: await conceptIdOf(root, README),
    statement,
    statementDigest: sha256(statement),
    ...(await evidenceOf(root, code)),
    ...evidence,
  };
  await put(root, CLAIM_FILE, stringify(value));
}

async function relation(root: string) {
  const value = {
    schemaVersion: 1,
    relationId: RELATION,
    from: { kind: "concept", id: await conceptIdOf(root, README) },
    to: { kind: "concept", id: await conceptIdOf(root, runtime) },
    type: "depends_on",
    ...(await evidenceOf(root, code)),
  };
  await put(root, RELATION_FILE, stringify(value));
}

/** Names the snapshot a generated index would be compiled from now as the one it was. */
async function bundleOfNow(root: string) {
  const snapshotId = repositoryKnowledgePublicationSnapshotId(await scanned(root));
  const bundle = await bundleOf(root);
  await change<{ sourceSnapshotId: string }>(root, bundle, (value) => {
    value.sourceSnapshotId = snapshotId;
  });
}

/** The bundle that the generated index opens. */
async function bundleOf(root: string): Promise<string> {
  const concept = parse(
    await readFile(resolve(root, await registrationOf(root, INDEX)), "utf8"),
  ) as {
    bundleId: string;
  };
  return shardedKnowledgeArtifactPath(structuralBundleDirectory, concept.bundleId, "yaml");
}

const archive: Change = (root) =>
  change<{ documentPolicy: { capacity: { overrides: object[] } } }>(root, LAYOUT, (layout) => {
    layout.documentPolicy.capacity.overrides.push({
      scopePath: "docs/specifications",
      role: "archive",
      maxDirectDocuments: 32,
      maxDocumentBearingChildDirectories: 32,
    });
  });

const forget = (root: string, file: string) => rm(resolve(root, file));

const GONE = { evidenceUnitVersionIds: [stableId("uv", "gone")] };

/** Makes the registration of a document stale, which the document without one is not. */
const outdate: Change = (root) =>
  changeRegistration(root, runtime, { sourceUnitVersionIds: GONE.evidenceUnitVersionIds });

/** One change of stored knowledge each, and whether a query answers otherwise after it. */
const knowledge: [
  name: string,
  change: Change,
  answers: "others" | "the same",
  earlier?: Change,
][] = [
  [
    "a registration was reviewed",
    (root) => changeRegistration(root, runtime, { assurance: "human_reviewed" }),
    "others",
  ],
  ["a registration rests on text that is gone", outdate, "others"],
  [
    "a registration names another document",
    (root) => changeRegistration(root, runtime, { path: DERIVED }),
    "others",
    outdate,
  ],
  [
    "a registration goes",
    async (root) => forget(root, await registrationOf(root, runtime)),
    "others",
    outdate,
  ],
  [
    "a registration is no concept any more",
    async (root) => put(root, await registrationOf(root, runtime), "schemaVersion: 1\n"),
    "others",
    outdate,
  ],
  ["a claim comes", (root) => claim(root), "others"],
  [
    "a claim rests on text that is gone",
    (root) => claim(root, GONE),
    "others",
    (root) => claim(root),
  ],
  ["a claim goes", (root) => forget(root, CLAIM_FILE), "others", (root) => claim(root)],
  ["a relation comes", relation, "others"],
  ["a relation goes", (root) => forget(root, RELATION_FILE), "others", relation],
  ["the bundle was compiled from these sources", bundleOfNow, "others"],
  ["the layout makes a folder an archive", archive, "others"],
  [
    "the layout gains a remark",
    (root) => edit(root, LAYOUT, (text) => `${text}# A remark.\n`),
    "the same",
  ],
  [
    "the policy gains a remark",
    (root) => edit(root, REPOSITORY_KNOWLEDGE_POLICY_PATH, (text) => `${text}# A remark.\n`),
    "the same",
  ],
  [
    "knowledge that no query reads comes",
    (root) => put(root, ".lervo/knowledge/instruction-bridges/bc/note.yaml", "a: 1\n"),
    "the same",
  ],
];

const files: [name: string, change: Change][] = [
  ["no file", () => Promise.resolve()],
  [
    "a registered document and the code a claim cites",
    async (root) => {
      await edit(root, README, (text) => `${text}\nOchrepatch again.\n`);
      await edit(root, code, (text) => `${text}\n// moved\n`);
    },
  ],
  [
    "a document that came and one that went",
    async (root) => {
      await put(root, CAME, "# Came\n\nOchrepatch that came.\n");
      await rm(resolve(root, DERIVED));
    },
  ],
];

describe("a corpus follows stored knowledge that moved (ADR-1209)", () => {
  describe.each(files)("with %s changed", (name, changeFiles) => {
    it.each(knowledge)("when %s, without a scan", async (_name, move, answered, earlier) => {
      const root = await repository();
      await earlier?.(root);
      pastRacyWindow();
      const before = await prepared(root);
      expect(before.scans).toBe(1);
      await move(root);
      await changeFiles(root);
      const after = await patchedAsWhole(root);
      if (name === "no file") {
        if (answered === "others") expect(after.results).not.toEqual(before.results);
        else expect(after.results).toEqual(before.results);
      }
      expect(after.kept).toEqual(await witnessOfFullPreparation(root));
    });
  });

  it("follows one change after another, and ends where it began", async () => {
    const root = await repository();
    pastRacyWindow();
    const first = await prepared(root);
    const registration = await registrationOf(root, runtime);
    const kept = new Map<string, string>();
    for (const path of [registration, LAYOUT, README])
      kept.set(path, await readFile(resolve(root, path), "utf8"));
    const restore = (path: string) => put(root, path, kept.get(path)!);
    const steps: Change[] = [
      () => claim(root),
      () => edit(root, README, (text) => `${text}\nOchrepatch later.\n`),
      () => forget(root, registration),
      () => archive(root),
      () => restore(README),
      () => restore(registration),
      () => forget(root, CLAIM_FILE),
      () => restore(LAYOUT),
    ];
    let last = first;
    for (const step of steps) {
      await step(root);
      last = await patchedAsWhole(root);
    }
    expect(last.results).toEqual(first.results);
    expect(await keptWitness(root)).toEqual(await witnessOfFullPreparation(root));
  });

  it("reads only the registration that moved", async () => {
    const root = await repository();
    pastRacyWindow();
    await reused(root);
    const registration = await registrationOf(root, runtime);
    const bundle = await bundleOf(root);
    await outdate(root);
    pastRacyWindow();
    const read = vi.spyOn(conceptFiles, "readConceptRegistryFile");
    const sources = vi.spyOn(fileSource, "readRepositoryFile");
    expect((await reused(root)).scans).toBe(0);
    expect(read.mock.calls.map(([file]) => file).sort()).toEqual(
      [registration, bundle].map((file) => resolve(root, file)).sort(),
    );
    expect(sources).not.toHaveBeenCalled();
  });

  const beyond: [name: string, of: (root: string) => string | Promise<string>][] = [
    ["a registration", (root) => registrationOf(root, runtime)],
    ["a document that the walk does not reach", () => runtime],
  ];
  it.each(beyond)("keeps what it made while only %s has such a stamp", async (_name, of) => {
    const root = await repository();
    await promisify(execFile)("git", ["init", "-q"], { cwd: root });
    await edit(root, ".gitignore", (text) => `${text}docs/specifications/\n`);
    pastRacyWindow();
    await prepared(root);
    const before = await keptWitness(root);
    const path = await of(root);
    await edit(root, path, (text) => `${text}\n`);
    const ahead = new Date(Date.now());
    await utimes(resolve(root, path), ahead, ahead);
    const racy = await prepared(root);
    expect(racy.scans).toBe(0);
    expect(racy.results).toEqual(racy.expected);
    const kept = await keptWitness(root);
    expect(kept).not.toEqual(before);
    expect(kept).toEqual(await witnessOfFullPreparation(root));
    await patchedAsWhole(root);
  });

  it("scans again when the layout moved and the scan had left text out", async () => {
    const root = await repository();
    await edit(root, REPOSITORY_KNOWLEDGE_POLICY_PATH, (text) =>
      text.replace(/maxTotalBytes: \d+/u, "maxTotalBytes: 200"),
    );
    pastRacyWindow();
    await prepared(root);
    await archive(root);
    pastRacyWindow();
    const after = await prepared(root);
    expect(after.scans).toBe(1);
    expect(after.results).toEqual(after.expected);
  });

  it("reports a document it could not read, and keeps no witness without it", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    const before = await keptWitness(root);
    await outdate(root);
    await edit(root, README, (text) => `${text}\nOchrepatch again.\n`);
    pastRacyWindow();
    const read = queryPublications.readKnowledgeQueryPublications;
    vi.spyOn(queryPublications, "readKnowledgeQueryPublications").mockImplementation(
      async (...asked) => {
        await chmod(resolve(root, README), 0);
        return read(...asked).finally(() => chmod(resolve(root, README), 0o644));
      },
    );
    const { scans, results } = await reused(root);
    vi.mocked(queryPublications.readKnowledgeQueryPublications).mockRestore();
    expect(scans).toBe(0);
    expect(results[0]!.unsearchedDocuments).toEqual([
      { reason: "unreadable", count: 1, paths: [README] },
    ]);
    expect(await keptWitness(root)).toEqual(before);
    await patchedAsWhole(root);
  });

  it("keeps no witness of a full preparation that could not read a document", async () => {
    const root = await repository();
    pastRacyWindow();
    const read = queryPublications.readKnowledgeQueryPublications;
    vi.spyOn(queryPublications, "readKnowledgeQueryPublications").mockImplementation(
      async (...asked) => {
        await chmod(resolve(root, README), 0);
        return read(...asked).finally(() => chmod(resolve(root, README), 0o644));
      },
    );
    const { results } = await prepared(root);
    vi.mocked(queryPublications.readKnowledgeQueryPublications).mockRestore();
    expect(results[0]!.unsearchedDocuments).toEqual([
      { reason: "unreadable", count: 1, paths: [README] },
    ]);
    expect(await keptWitness(root)).toBeNull();
    // The next query reads the document, and has to scan for it.
    expect((await reused(root)).scans).toBe(1);
    await patchedAsWhole(root);
  });

  const observed: [name: string, part: keyof PreparedCorpusReads][] = [
    ["stored knowledge", "stored"],
    ["a publication beyond the walk", "publications"],
  ];
  /** Prepares while one part of what a preparation reads beyond the walk cannot be observed. */
  async function unobserved(root: string, part: keyof PreparedCorpusReads) {
    const finish = CorpusReadObserver.prototype.finish;
    const spy = vi.spyOn(CorpusReadObserver.prototype, "finish").mockImplementation(function (
      this: CorpusReadObserver,
    ) {
      const reads = finish.call(this);
      return { ...reads, [part]: { ...reads[part], complete: false } };
    });
    try {
      return await prepared(root);
    } finally {
      spy.mockRestore();
    }
  }
  it.each(observed)("leaves all it kept when %s was not observed", async (_name, part) => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    const before = await keptWitness(root);
    await claim(root);
    await edit(root, README, (text) => `${text}\nOchrepatch again.\n`);
    pastRacyWindow();
    expect((await unobserved(root, part)).scans).toBe(0);
    expect(await keptWitness(root)).toEqual(before);
    // The index still is the one that witness names, so the next query follows it.
    await patchedAsWhole(root);
  });
  it.each(observed)("keeps no witness in full when %s was not observed", async (_name, part) => {
    const root = await repository();
    pastRacyWindow();
    expect((await unobserved(root, part)).scans).toBe(1);
    expect(await keptWitness(root)).toBeNull();
  });

  it("keeps no witness of stored knowledge it could not observe", async () => {
    const root = await repository();
    pastRacyWindow();
    await prepared(root);
    const before = await keptWitness(root);
    await claim(root);
    const closed = resolve(root, ".lervo/knowledge/instruction-bridges");
    await put(root, ".lervo/knowledge/instruction-bridges/note.yaml", "a: 1\n");
    await chmod(closed, 0);
    pastRacyWindow();
    try {
      const after = await reused(root);
      expect(after.scans).toBe(0);
      expect(await keptWitness(root)).toEqual(before);
    } finally {
      await chmod(closed, 0o755);
    }
    await patchedAsWhole(root);
  });
});

describe("a full preparation that read a file just written is followed (ADR-1209)", () => {
  const written: [name: string, path: (root: string) => string | Promise<string>][] = [
    ["a document", () => README],
    ["a document without a registration", () => DERIVED],
    ["a code file", () => code],
    ["a registration", (root) => registrationOf(root, runtime)],
    ["the layout", () => LAYOUT],
  ];
  it.each(written)("when it is %s, and reads it again", async (_name, of) => {
    const root = await repository();
    const path = await of(root);
    pastRacyWindow();
    await edit(root, path, (text) => `${text}\n`);
    await atLastChangeOf(root, path);
    expect((await prepared(root)).scans).toBe(1);
    expect(await keptWitness(root)).not.toBeNull();
    // Another write of the same size within the stamp's grain would leave the stamp as it was.
    const reads = vi.spyOn(fileSource, "readRepositoryFile");
    const concepts = vi.spyOn(conceptFiles, "readConceptRegistryFile");
    pastRacyWindow();
    const { scans } = await reused(root);
    const read = [
      ...reads.mock.calls.map(([, source]) => source.path),
      ...concepts.mock.calls.map(([file]) => file),
    ];
    reads.mockRestore();
    concepts.mockRestore();
    expect(scans).toBe(0);
    if (path !== LAYOUT)
      expect(read.some((file) => file === path || file === resolve(root, path))).toBe(true);
    const { kept } = await patchedAsWhole(root);
    expect(kept).toEqual(await witnessOfFullPreparation(root));
  });

  it("when it is a claim", async () => {
    const root = await repository();
    pastRacyWindow();
    await claim(root);
    await atLastChangeOf(root, CLAIM_FILE);
    expect((await prepared(root)).scans).toBe(1);
    const { kept } = await patchedAsWhole(root);
    expect(kept).toEqual(await witnessOfFullPreparation(root));
  });

  it("when it is a registered document that the walk does not reach", async () => {
    const root = await repository();
    await promisify(execFile)("git", ["init", "-q"], { cwd: root });
    await edit(root, ".gitignore", (text) => `${text}docs/specifications/\n`);
    pastRacyWindow();
    await edit(root, runtime, (text) => `${text}\nOchrepatch beyond the walk.\n`);
    await atLastChangeOf(root, runtime);
    expect((await prepared(root)).scans).toBe(1);
    expect(await keptWitness(root)).not.toBeNull();
    const { kept } = await patchedAsWhole(root);
    expect(kept).toEqual(await witnessOfFullPreparation(root));
  });

  const named: [name: string, bytes: string | Buffer, found: boolean][] = [
    ["a text", "# Named\n\nOchrepatch by its name.\n", true],
    ["no text yet", Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]), false],
  ];
  it.each(named)(
    "when the scan judges it by its name and it is %s",
    async (_name, bytes, found) => {
      const root = await repository();
      const registration = await registrationOf(root, runtime);
      await change<{ path: string }>(root, registration, (concept) => {
        concept.path = NAMED;
      });
      await rm(resolve(root, runtime));
      pastRacyWindow();
      await put(root, NAMED, bytes);
      await atLastChangeOf(root, NAMED);
      const first = await prepared(root);
      expect(first.scans).toBe(1);
      expect(first.results[0]!.hits.some(({ path }) => path === NAMED)).toBe(found);
      // Another write of the same size within the stamp's grain would leave the stamp as it was.
      expect((await keptWitness(root))!.fingerprint.files).toContain(
        JSON.stringify([NAMED, resolve(root, NAMED), UNVOUCHED_STAMP]),
      );
      pastRacyWindow();
      const next = await prepared(root);
      expect(next.scans).toBe(1);
      expect(next.results).toEqual(next.expected);
      expect((await reused(root)).scans).toBe(0);
    },
  );

  it("without a second scan when it is an image, whose bytes nothing read", async () => {
    const root = await repository();
    pastRacyWindow();
    await put(root, IMAGE, "image");
    await atLastChangeOf(root, IMAGE);
    expect((await prepared(root)).scans).toBe(1);
    await patchedAsWhole(root);
  });

  it("when several were, edit after edit", async () => {
    const root = await repository();
    pastRacyWindow();
    await atLastChangeOf(root, DERIVED);
    expect((await prepared(root)).scans).toBe(1);
    for (const text of ["# One\n\nOchrepatch.\n", "# Two\n\nOchrepatch.\n"]) {
      await put(root, runtime, text);
      await atLastChangeOf(root, runtime);
      const racy = await prepared(root);
      expect(racy.scans).toBe(0);
      expect(racy.results).toEqual(racy.expected);
    }
    const { kept } = await patchedAsWhole(root);
    expect(kept).toEqual(await witnessOfFullPreparation(root));
  });
});
