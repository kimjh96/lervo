import { readFile, rm, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defaultDocumentFreshnessPolicy,
  lintRepositoryKnowledge,
  MAXIMUM_FRESHNESS_DEPENDENCY_PATHS,
  observeDocumentFreshnessFindings,
  readDocumentFreshnessAssessments,
  REPOSITORY_KNOWLEDGE_POLICY_PATH,
  sha256,
} from "@lervo/repository-knowledge";

import { admitRequest } from "../src/freshness-candidate-request.js";
import {
  captureFreshnessDependencies,
  freshnessDependenciesCurrent,
  freshnessDependencyDrift,
} from "../src/freshness-dependencies.js";
import {
  expandFreshnessPathChanges,
  type FreshnessFolders,
} from "../src/freshness-directory-evidence.js";
import { freshnessListingText } from "../src/freshness-directory-listing.js";
import { buildFreshnessEvidenceBundle } from "../src/freshness-evidence-bundle.js";
import { freshnessDirectoryListing } from "../src/freshness-folder-counts.js";
import { buildFreshnessRequests } from "../src/freshness-request-bound.js";
import { inspectDocumentFreshnessStatus } from "../src/freshness-status-report.js";
import { listFreshnessCandidates, readFreshnessCycleState } from "../src/freshness-state-store.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { testNow } from "./utc-day-clock.js";

// The fixture repository stands in for the store's view; the route is tested with the store.
vi.mock("../src/knowledge-write-route.js", async (original) => ({
  ...(await original<typeof import("../src/knowledge-write-route.js")>()),
  readKnowledgeOwnerWriteRoute: async () => ({ route: "view" }),
}));

const GUIDE = "docs/specs/runtime.md";
const fixtures: FreshnessFixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true });
  }
});

/** A document that names `src/`, or the folder given, and what it says besides. */
async function documented(
  options: { folder?: string; says?: string; files?: Record<string, string> } = {},
) {
  const f = await freshnessFixture(5);
  fixtures.push(f);
  const folder = options.folder ?? "src";
  await f.write("src/runtime.ts", "export const alive = true;\n");
  for (const [path, content] of Object.entries(options.files ?? {})) await f.write(path, content);
  await f.write(GUIDE, `# Runtime\n\nThe parts are in \`${folder}/\`.\n\n${options.says ?? ""}\n`);
  await f.commit("document the runtime");
  return f;
}

async function findingOf(f: FreshnessFixture, target: string, via: string | null) {
  await f.queueSuspicion(GUIDE, target, via);
  const observed = await observeDocumentFreshnessFindings({
    repositoryRoot: f.root,
    now: new Date(testNow()),
  });
  if (observed.status !== "observed") throw new Error("Finding observation unavailable");
  return observed.findings.find((item) => item.documentPath === GUIDE)!;
}

/** The finding about the whole folder, as an observation without the changed file gives it. */
async function folderFinding(f: FreshnessFixture, folder: string, changed: string) {
  const finding = await findingOf(f, folder, changed);
  const [change] = finding.connectedPathChanges;
  return { ...finding, connectedPathChanges: [{ ...change!, path: folder }] };
}

const bundleOf = async (f: FreshnessFixture, finding: Awaited<ReturnType<typeof findingOf>>) =>
  buildFreshnessEvidenceBundle({
    repositoryRoot: f.root,
    finding,
    content: await readFile(resolve(f.root, GUIDE)),
  });

describe("the changes of a folder (ADR-1070)", () => {
  async function manyChanges(count: number) {
    const f = await documented();
    for (let index = 0; index < count; index += 1)
      await f.write(`src/part${index}.ts`, `export const part = ${index};\n`);
    await f.commit("add the parts");
    return expandFreshnessPathChanges({
      repositoryRoot: f.root,
      documentText: "",
      finding: await folderFinding(f, "src", "src/part0.ts"),
    });
  }

  it("lists as many files as one witness binds", async () => {
    const { changes, directories, gaps } = await manyChanges(256);
    expect(gaps).toEqual([]);
    expect(changes).toHaveLength(256);
    expect(directories).toMatchObject([{ examined: 256, omitted: 0, nextCursor: null }]);
    expect(changes[0]).toMatchObject({ disposition: "added", beforeHash: null });
    expect(changes.every((change) => change.afterHash !== null)).toBe(true);
  });

  it("lists a folder with more changes than that (ADR-1134)", async () => {
    const { changes, directories, gaps } = await manyChanges(257);
    expect(gaps).toEqual([]);
    expect(changes).toHaveLength(16);
    expect(directories).toMatchObject([
      { examined: 257, omitted: 0, nextCursor: null, listing: { unread: 241 } },
    ]);
    expect(directories[0]!.listing!.lines).toEqual(["src/ (directly in it): 257 added"]);
  });

  it("reads the changes the document speaks of first, however deep they are (ADR-1134)", async () => {
    const f = await documented();
    const deep = "src/one/two/three";
    for (let index = 0; index < 300; index += 1)
      await f.write(`src/part${index}.ts`, `export const part = ${index};\n`);
    for (const name of ["history-reader", "sharedIndex", "index", "plain", "main", "../main"])
      await f.write(`${deep}/${name}.ts`, "export const stalledAfter = 90;\n");
    await f.commit("add the parts");
    const finding = await folderFinding(f, "src", "src/part0.ts");
    const read = async (documentText: string) => {
      const { changes } = await expandFreshnessPathChanges({
        ...{ repositoryRoot: f.root, finding, documentText, folders: "listed_named" },
      });
      return changes.map(({ path }) => path.replace(`${deep}/`, ""));
    };
    expect(await read("The history reader waits, and so does the shared index.")).toEqual([
      "history-reader.ts",
      "sharedIndex.ts",
    ]);
    // One plain word is no name of a file, its name with the ending is.
    expect(await read("A plain sentence about an index.")).toEqual([]);
    expect(await read("See `plain.ts`.")).toEqual(["plain.ts"]);
    // A name that two files have points to neither.
    expect(await read("See `main.ts`.")).toEqual([]);
    // Beside the least deep files, which take the rest of the room.
    const { changes: beside } = await expandFreshnessPathChanges({
      ...{ repositoryRoot: f.root, finding, documentText: "The history reader waits." },
    });
    expect(beside).toHaveLength(16);
    expect(beside[0]!.path).toBe(`${deep}/history-reader.ts`);
    // One whose change is too large to read is named, never passed over.
    await f.write(`${deep}/plain.ts`, `export const text = "${"x".repeat(9_000)}";\n`);
    await f.commit("make one large");
    finding.currentRevision = (await f.git(["rev-parse", "HEAD"])).trim();
    const { directories } = await expandFreshnessPathChanges({
      ...{ repositoryRoot: f.root, finding, documentText: "See `plain.ts`." },
    });
    expect(directories[0]!.listing!.named).toEqual([
      { name: "plain.ts", files: [`added ${deep}/plain.ts (change not read)`] },
    ]);
    // The question asked again after an answer that lacked it carries it whole.
    const again = await expandFreshnessPathChanges({
      ...{ repositoryRoot: f.root, finding, documentText: "See `plain.ts`." },
      lacked: `The change of \`${deep}/plain.ts\` was not supplied.`,
    });
    expect(again.changes[0]!.path).toBe(`${deep}/plain.ts`);
    expect(again.directories[0]!.listing!.named).toEqual([
      { name: "plain.ts", files: [`added ${deep}/plain.ts`] },
    ]);
  });

  /** The list of `src` after 300 of its files and `change`, for a document that says `documentText`. */
  async function listedAfter(
    f: FreshnessFixture,
    before: () => Promise<void>,
    change: () => Promise<void>,
    documentText: string,
    folders: FreshnessFolders = "listed_named",
  ) {
    const parts = async (value: number) => {
      for (let index = 0; index < 300; index += 1)
        await f.write(`src/part${index}.ts`, `export const part = ${value};\n`);
    };
    await parts(1);
    await before();
    await f.commit("before");
    const verifiedRevision = (await f.git(["rev-parse", "HEAD"])).trim();
    await parts(2);
    await change();
    await f.commit("after");
    const finding = { ...(await folderFinding(f, "src", "src/part0.ts")), verifiedRevision };
    const { changes, directories } = await expandFreshnessPathChanges({
      ...{ repositoryRoot: f.root, finding, documentText, folders },
    });
    return { read: changes.map(({ path }) => path), listing: directories[0]!.listing! };
  }
  const move = (f: FreshnessFixture, names: readonly string[]) =>
    f.git(["mv", ...names.map((name) => `src/core/${name}.ts`), "src/bulk/"]);

  it("gives both places of the moved files the document speaks of (ADR-1134)", async () => {
    const f = await documented();
    const names = ["history-reader", "queue-writer", "room-opener", "turn-counter", "wait-clock"];
    const text = (name: string) =>
      Array.from({ length: 30 }, (_, line) => `export const v${line} = "${name}";\n`).join("");
    const { read, listing } = await listedAfter(
      f,
      async () => {
        await f.write("src/bulk/stays.ts", text("stays"));
        for (const name of [...names, "other-part"])
          await f.write(`src/core/${name}.ts`, text(name));
      },
      async () => {
        await move(f, [...names, "other-part"]);
        await f.write("src/bulk/wait-clock.ts", `${text("wait-clock")}// ${"x".repeat(200)}\n`);
      },
      names.map((name) => `\`${name}.ts\` is in the core folder.`).join("\n"),
    );
    // Only the one that changed as well has something the list does not tell.
    expect(listing.named).toEqual(
      names.map((name) => {
        const places = `src/core/${name}.ts → src/bulk/${name}.ts`;
        const files =
          name === "wait-clock"
            ? [`moved and changed ${places} (change not read)`]
            : [`moved ${places}`];
        return { name: `${name}.ts`, files };
      }),
    );
    expect(read).toEqual([]);
  });

  it("names or counts every file the document speaks of (ADR-1134)", async () => {
    const f = await documented();
    const moving = Array.from({ length: 40 }, (_, index) => `moving-part-${index}-of-many`);
    const changed = Array.from({ length: 30 }, (_, index) => `changed-part-${index}-x`);
    const { listing } = await listedAfter(
      f,
      async () => {
        await f.write("src/bulk/stays.ts", "export {};\n");
        for (const name of moving)
          await f.write(`src/core/${name}.ts`, `export const name = "${name.repeat(9)}";\n`);
        for (const name of changed) await f.write(`src/core/${name}.ts`, "export {};\n");
      },
      async () => {
        await move(f, moving);
        for (const name of changed)
          await f.write(`src/core/${name}.ts`, `export const text = "${"x".repeat(6_000)}";\n`);
      },
      [...moving, ...changed].map((name) => `See \`${name}.ts\`.`).join("\n"),
    );
    expect(listing.named!.length + listing.namedMore!).toBe(70);
    // What a move settles comes before what stays undetermined without its change.
    expect(listing.named![0]!.files[0]).toMatch(/^moved /u);
    expect(listing.unchangedMore).toBeUndefined();
    // The reviewer's excerpt of 6 KiB holds the whole list, however many subfolders it counts.
    const text = freshnessListingText("src", { ...listing, lines: ["x".repeat(3 * 1024)] });
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(6 * 1024);
    expect(text).toContain(`${listing.namedMore} more names in the document that changed files`);
  });

  it("lists a folder with very many subfolders by its largest changes (ADR-1134)", () => {
    const files = Array.from({ length: 4_000 }, (_, at) => `src/part${at}/deep/a.ts`);
    files.push(...["b", "c", "d"].map((name) => `src/part3999/deep/${name}.ts`));
    const folders = new Set(files.flatMap((path) => [path.slice(0, -5), path.slice(0, -10)]));
    const lines = freshnessDirectoryListing({
      path: "src",
      files: files.map((path) => ({ status: "M", path, renamedTo: null })),
      ...{ before: folders, after: folders },
    });
    expect(lines).toContain("src/part3999/: 4 modified");
    expect(Buffer.byteLength(lines.slice(0, -1).join("\n"))).toBeLessThanOrEqual(3 * 1024);
    expect(lines.at(-1)).toBe(`and changes in ${4_001 - lines.length} more places below src/`);
  });

  it("ties a shared name to the file whose folder the document writes (ADR-1134)", async () => {
    const f = await documented();
    const places = ["src/deep/er/host/main.ts", "src/deep/er/core/main.ts"];
    // Two files end in `parts/index.ts`, so it points to neither.
    const alike = ["src/one/parts/index.ts", "src/two/parts/index.ts"];
    const scene = async (value: string) => {
      for (const place of [...places, ...alike])
        await f.write(place, `export const waits = "${value}";\n`);
    };
    const { listing } = await listedAfter(
      f,
      () => scene("short"),
      () => scene("x".repeat(9_000)),
      "`host/main.ts` waits 60 seconds, unlike the other `main.ts` and `parts/index.ts`.",
    );
    // The one whose folder the document writes comes first.
    expect(listing.named).toEqual([
      { name: "main.ts", files: places.map((at) => `modified ${at} (change not read)`) },
      { name: "index.ts", files: alike.map((at) => `modified ${at} (change not read)`) },
    ]);
  });

  it("tells what became of each file it names, and says nothing of the others (ADR-1134)", async () => {
    const f = await documented();
    const { listing } = await listedAfter(
      f,
      async () => {
        for (const name of ["list-keeper", "stays-one", "queue", "read-token", "stays-token"])
          await f.write(`src/core/${name}.ts`, `export const name = "${name.repeat(9)}";\n`);
        await f.write("src/core/wait-clock.ts", "export const waits = 60;\n");
        // The same names where nothing changed, below the folder and outside it.
        await f.write("src/web/queue.ts", "export const web = 1;\n");
        await f.write("packages/desk/list-keeper.ts", "export const desk = 1;\n");
        await f.write("src/bulk/stays.ts", "export {};\n");
        for (const place of ["core", "bulk"]) await f.write(`src/${place}/alike-one.ts`, "\n");
      },
      async () => {
        await move(f, ["list-keeper", "queue"]);
        // Rewritten as it moved, so Git sees one file gone and another one new.
        await f.write("src/bulk/list-keeper.ts", `export const text = "${"q".repeat(9_000)}";\n`);
        // It may not be read under its old name, so it is only counted, and not called unchanged.
        await f.git(["mv", "src/core/read-token.ts", "src/core/plain-reader.ts"]);
        await f.remove("src/core/wait-clock.ts");
      },
      "In core: `list-keeper.ts`, `stays-one.ts`, `queue`, `alike-one.ts`, `wait-clock.ts`, `plain-reader.ts`, and `stays-token.ts`.",
    );
    const named = {
      "list-keeper.ts": [
        // "In core: `list-keeper.ts`" points to this one, so it comes first.
        "gone from src/core/list-keeper.ts",
        "added src/bulk/list-keeper.ts (change not read)",
        "stands at packages/desk/list-keeper.ts, outside this folder",
      ],
      "wait-clock.ts": ["gone from src/core/wait-clock.ts"],
      queue: ["moved src/core/queue.ts → src/bulk/queue.ts", "not changed src/web/queue.ts"],
      "alike-one.ts": ["not changed src/bulk/alike-one.ts", "not changed src/core/alike-one.ts"],
      "stays-one.ts": ["not changed src/core/stays-one.ts"],
    };
    expect(listing.named).toEqual(Object.entries(named).map(([name, files]) => ({ name, files })));
    const text = freshnessListingText("src", listing);
    for (const name of ["plain-reader", "stays-token"]) expect(text).not.toContain(name);
    for (const [name, files] of Object.entries(named))
      expect(text).toContain(`\n${name}: ${files.join(", ")}`);
  });

  it("tells a file once, and a deletion without the room of a change (ADR-1134)", async () => {
    const f = await documented();
    const gone = ["alarm-bell", "alarm-hand"];
    const { listing } = await listedAfter(
      f,
      async () => {
        for (const name of [...gone, "queue", "wait-clock"])
          await f.write(`src/core/${name}.ts`, `export const name = "${name}";\n`);
        await f.write("packages/desk/desk-lamp.ts", "export {};\n");
      },
      async () => {
        for (const name of gone) await f.remove(`src/core/${name}.ts`);
        for (const name of ["queue", "wait-clock"])
          await f.write(`src/core/${name}.ts`, `export const name = "other ${name}";\n`);
      },
      "`alarm-bell.ts`, `alarm-hand.ts`, `queue`, `queue.ts`, `wait-clock.ts`, and `desk-lamp.ts`.",
      "whole_when_they_fit",
    );
    // The changes of both files that stand are read. No file below the folder is a desk lamp.
    expect(listing.named).toEqual([
      ...gone.map((name) => ({ name: `${name}.ts`, files: [`gone from src/core/${name}.ts`] })),
      { name: "queue.ts", files: ["modified src/core/queue.ts"] },
      { name: "wait-clock.ts", files: ["modified src/core/wait-clock.ts"] },
    ]);
  });

  it("lists a folder whose changes are larger than one question carries (ADR-1134)", async () => {
    const f = await documented();
    for (const name of ["one/a", "one/b", "two/c"])
      await f.write(`src/${name}.ts`, `export const text = "${"x".repeat(30_000)}";\n`);
    await f.commit("add large files");
    const { changes, directories, gaps } = await expandFreshnessPathChanges({
      repositoryRoot: f.root,
      documentText: "",
      finding: await folderFinding(f, "src", "src/one/a.ts"),
    });
    expect(gaps).toEqual([]);
    // None of the large ones fits beside the list.
    expect(changes).toEqual([]);
    expect(directories[0]!.listing).toEqual({
      unread: 3,
      lines: ["src/one/: new folder, 2 added", "src/two/: new folder, 1 added"],
    });
  });

  it.each([
    ["goes with its nearest files while they fit one request", 0, 16],
    ["goes with the named files alone when the rest would take several requests", 300, 1],
  ])("the list %s (ADR-1134)", async (_, sentences, files) => {
    const f = await documented({
      says: `See \`part7.ts\`. ${"The part keeps its count. ".repeat(sentences)}`.trim(),
    });
    for (let index = 0; index < 300; index += 1)
      await f.write(`src/part${index}.ts`, `export const part = ${index};\n`);
    await f.commit("add the parts");
    const { pages } = await buildFreshnessRequests({
      repositoryRoot: f.root,
      finding: await folderFinding(f, "src", "src/part0.ts"),
      content: Buffer.from(await f.read(GUIDE)),
      maximumTokens: 30_000,
    });
    expect(pages).toHaveLength(1);
    const read = new Set(pages.flatMap((page) => page.changedPaths.map(({ path }) => path)));
    expect(read).toContain("src/part7.ts");
    expect(read.size).toBe(files);
  });

  it("reads the policy below .lervo and leaves the store's records out", async () => {
    const folder = ".lervo/knowledge";
    const f = await documented({ folder });
    const policy = resolve(f.root, folder, "policy.yaml");
    await writeFile(policy, `${await readFile(policy, "utf8")}\n`);
    await f.commit("change the policy");
    const finding = await folderFinding(f, folder, `${folder}/policy.yaml`);
    const head = async () => (await f.git(["rev-parse", "HEAD"])).trim();
    const read = async (verifiedRevision: string | null) =>
      expandFreshnessPathChanges({
        repositoryRoot: f.root,
        documentText: "",
        finding: { ...finding, verifiedRevision, currentRevision: await head() },
      });

    const withPolicy = await head();
    // More records than one witness binds, which do not count: none of them is ever evidence.
    for (let index = 0; index <= MAXIMUM_FRESHNESS_DEPENDENCY_PATHS; index += 1)
      await f.write(`${folder}/source-lineage/${index}.json`, "{}\n");
    await f.commit("add the store's records");
    const both = await read(finding.verifiedRevision);
    expect(both.changes.map((change) => change.path)).toEqual([`${folder}/policy.yaml`]);
    expect(both.gaps).toEqual([]);
    expect(await read(withPolicy)).toMatchObject({
      changes: [],
      gaps: [{ reason: "changed_path_not_readable", path: folder }],
    });
  });

  it("leaves out a file whose new name may not be read", async () => {
    const settings = "export const settings = { retries: 3, timeout: 200, verbose: false };\n";
    const f = await documented({ files: { "src/settings.ts": settings } });
    await f.write("src/runtime.ts", "export const alive = false;\n");
    await f.remove("src/settings.ts");
    await f.write("src/.lervo/settings.ts", settings);
    await f.commit("move the settings");
    const { changes, gaps } = await expandFreshnessPathChanges({
      repositoryRoot: f.root,
      documentText: "",
      finding: await folderFinding(f, "src", "src/runtime.ts"),
    });
    expect(changes.map((change) => change.path)).toEqual(["src/runtime.ts"]);
    expect(gaps).toEqual([]);
  });

  it("keeps each change whole when many share one bundle", async () => {
    const f = await documented();
    const lines = (index: number) =>
      Array.from(
        { length: 30 },
        (_, line) => `export const part${index}x${line} = "${"y".repeat(50)}";`,
      );
    for (let index = 0; index < 40; index += 1)
      await f.write(`src/part${index}.ts`, `${lines(index).join("\n")}\n`);
    await f.commit("add the parts");
    // Forty changed files, not one folder: a folder this large is told by a list (ADR-1134).
    const one = await findingOf(f, "src", "src/part0.ts");
    const [change] = one.connectedPathChanges;
    const finding = {
      ...one,
      connectedPathChanges: Array.from({ length: 40 }, (_, index) => ({
        ...change!,
        path: `src/part${index}.ts`,
      })),
    };
    const { bundle } = await buildFreshnessEvidenceBundle({
      repositoryRoot: f.root,
      finding,
      content: await readFile(resolve(f.root, GUIDE)),
    });
    expect(bundle.changedPaths).toHaveLength(40);
    expect(bundle.changedPaths.filter((change) => change.diff === null)).toEqual([]);
    expect(bundle.evidenceTruncated).toBe(false);
  });
});

describe("a request no judgment could be bound to (ADR-1070)", () => {
  it("is not sent, and says which path left it without a witness", async () => {
    const f = await documented();
    const finding = await findingOf(f, "src", "src/runtime.ts");
    const { bundle } = await buildFreshnessEvidenceBundle({
      repositoryRoot: f.root,
      finding,
      content: await readFile(resolve(f.root, GUIDE)),
    });
    const gap = { reason: "too_many_dependency_paths", path: null } as const;
    expect(
      await admitRequest({
        root: f.root,
        bundle: { ...bundle, coverage: { ...bundle.coverage, status: "ready" } },
        dependencies: { witness: null, gap },
        receiptHash: "receipt",
        estimatedTokens: 1,
        policy: defaultDocumentFreshnessPolicy,
        tokensAvailable: defaultDocumentFreshnessPolicy.maximumTokensPerDay,
      }),
    ).toEqual({
      withheld: {
        status: "evidence_deferred",
        reason: "freshness_evidence_unavailable",
        receiptHash: "receipt",
        nextCursor: null,
        gaps: [gap],
      },
    });
  });
});

describe("what a judgment is bound to (ADR-1070)", () => {
  const LINKED = "docs/specs/linked.md";

  async function linkedWitness(says: string, files: Record<string, string> = {}) {
    const f = await documented({ says, files });
    await f.write("src/runtime.ts", "export const alive = true;\nexport const count = 2;\n");
    await f.commit("add a counter");
    const finding = await findingOf(f, "src", "src/runtime.ts");
    return {
      f,
      captured: await captureFreshnessDependencies({ root: f.root, finding, evidence: [] }),
    };
  }

  it("holds while a linked file is edited, and ends when it is no file any more", async () => {
    const { f, captured } = await linkedWitness("See [the linked document](linked.md).", {
      [LINKED]: "# Linked\n",
    });
    const witness = captured.witness!;
    expect(witness.references?.map((item) => item.path)).toEqual([LINKED]);
    expect(witness.objects.map((item) => item.path)).not.toContain(LINKED);

    await f.write(LINKED, "# Linked\n\nNew words.\n");
    expect(await freshnessDependenciesCurrent(f.root, witness)).toBe(true);
    await f.commit("edit the linked document");
    expect(await freshnessDependenciesCurrent(f.root, witness)).toBe(true);

    await f.remove(LINKED);
    expect(await freshnessDependenciesCurrent(f.root, witness)).toBe(false);
    await f.write(`${LINKED}/inner.md`, "# Inner\n");
    await f.commit("put a folder where the file was");
    expect(await freshnessDependenciesCurrent(f.root, witness)).toBe(false);
    // A file put back only in the working tree does not bring the committed one back.
    await rm(resolve(f.root, LINKED), { recursive: true });
    await f.write(LINKED, "# Linked\n");
    expect(await freshnessDependenciesCurrent(f.root, witness)).toBe(false);
  });

  it("binds a changed file to its bytes although the document links it too", async () => {
    const f = await documented({ says: "See [the runtime](../../src/runtime.ts)." });
    await f.write("src/runtime.ts", "export const alive = true;\nexport const count = 2;\n");
    await f.commit("add a counter");
    const finding = await findingOf(f, "src/runtime.ts", null);
    expect(finding.connectedPathChanges.map((item) => item.path)).toEqual(["src/runtime.ts"]);
    expect(finding.references.map((item) => item.target)).toContain("src/runtime.ts");
    const { witness } = await captureFreshnessDependencies({ root: f.root, finding, evidence: [] });
    expect(witness!.objects.map((item) => item.path)).toEqual(["src/runtime.ts"]);
    expect(witness!.references?.map((item) => item.path) ?? []).not.toContain("src/runtime.ts");
    await f.write("src/runtime.ts", "export const alive = false;\n");
    expect(await freshnessDependenciesCurrent(f.root, witness!)).toBe(false);
  });

  it("binds nothing when changed, cited, and linked paths are over the bound", async () => {
    const f = await documented();
    const finding = await findingOf(f, "src", "src/runtime.ts");
    const [reference] = finding.references;
    const linking = (count: number) => ({
      ...finding,
      references: Array.from({ length: count }, (_, index) => ({
        ...reference!,
        target: `docs/linked-${index}.md`,
      })),
    });
    const bound = async (count: number) =>
      (await captureFreshnessDependencies({ root: f.root, finding: linking(count), evidence: [] }))
        .gap;
    const changed = new Set(finding.connectedPathChanges.map((item) => item.path)).size;
    expect(await bound(MAXIMUM_FRESHNESS_DEPENDENCY_PATHS - changed)).toBeNull();
    expect(await bound(MAXIMUM_FRESHNESS_DEPENDENCY_PATHS - changed + 1)).toEqual({
      reason: "too_many_dependency_paths",
      path: null,
    });
  });

  it("names a linked path that may not be read, and binds the rest", async () => {
    const { captured } = await linkedWitness("Its state is in `.lervo/state/`.");
    expect(captured.gap).toBeNull();
    expect(captured.witness!.unread).toEqual([".lervo/state"]);
  });

  it("says which changed path left it without a witness", async () => {
    const { f } = await linkedWitness("");
    const finding = await findingOf(f, "src", "src/runtime.ts");
    const [change] = finding.connectedPathChanges;
    expect(
      await captureFreshnessDependencies({
        root: f.root,
        finding: {
          ...finding,
          connectedPathChanges: [{ ...change!, path: ".lervo/state/knowledge/x.json" }],
        },
        evidence: [],
      }),
    ).toEqual({
      witness: null,
      gap: { reason: "changed_path_not_readable", path: ".lervo/state/knowledge/x.json" },
    });
  });

  it("tells a link, an unread policy, and a Git that did not answer apart", async () => {
    const f = await documented();
    const observed = await findingOf(f, "src", "src/runtime.ts");
    const [change] = observed.connectedPathChanges;
    const finding = { ...observed, connectedPathChanges: [{ ...change!, path: "src/runtime.ts" }] };
    const reasonFor = async (currentRevision: string) =>
      (
        await captureFreshnessDependencies({
          root: f.root,
          finding: { ...finding, currentRevision },
          evidence: [],
        })
      ).gap?.reason;
    const unknownRevision = "0".repeat(40);
    expect(await reasonFor(unknownRevision)).toBe("dependencies_unreadable");
    const { gaps } = await expandFreshnessPathChanges({
      repositoryRoot: f.root,
      documentText: "",
      finding: { ...finding, currentRevision: unknownRevision },
    });
    expect(gaps.map((gap) => gap.reason)).toEqual(["changed_path_unreadable"]);
    await rm(resolve(f.root, "src/runtime.ts"));
    await symlink("../docs", resolve(f.root, "src/runtime.ts"));
    await f.commit("put a link where the file was");
    const head = (await f.git(["rev-parse", "HEAD"])).trim();
    expect(await reasonFor(head)).toBe("dependency_not_file_or_directory");
    await writeFile(resolve(f.root, REPOSITORY_KNOWLEDGE_POLICY_PATH), "{");
    expect(await reasonFor(head)).toBe("knowledge_policy_unreadable");
  });

  it("settles no staleness report about a linked file that changed after the answer", async () => {
    const { f } = await linkedWitness("See [the linked document](linked.md).", {
      [LINKED]: "# Linked\n",
    });
    const stale = async () =>
      (await lintRepositoryKnowledge(f.root, { documentStaleness: "evaluate" })).issues.some(
        (issue) => issue.path === GUIDE && issue.code === "document_stale",
      );
    await f.plan({ [GUIDE]: { operation: "no_change_needed" } });
    await f.cycle();
    await f.cycle();
    expect(await readDocumentFreshnessAssessments(f.root)).toHaveLength(1);
    expect(await stale()).toBe(false);
    await f.write(LINKED, "# Linked\n\nNew words.\n");
    expect(await stale()).toBe(true);
    await f.commit("edit the linked document");
    expect(await stale()).toBe(true);
  });
});

describe("files whose name says they may hold secrets (ADR-1070)", () => {
  const SECRET = "TOPSECRET";
  const secrets = {
    ".env": `KEY=${SECRET}\n`,
    "credentials.json": `{"key":"${SECRET}"}\n`,
    "server.pem": `${SECRET}\n`,
  };

  it.each(Object.entries(secrets))("sends no bytes of %s that changed alone", async (name, old) => {
    const path = `src/${name}`;
    const f = await documented({ files: { [path]: old } });
    await f.write(path, `${old}${SECRET}2\n`);
    await f.commit("change the secret");
    const observed = await findingOf(f, "src", path);
    const [change] = observed.connectedPathChanges;
    const finding = { ...observed, connectedPathChanges: [{ ...change!, path }] };
    const { bundle } = await bundleOf(f, finding);
    expect(JSON.stringify(bundle)).not.toContain(SECRET);
    expect(bundle.coverage).toMatchObject({
      status: "unavailable",
      gaps: [{ reason: "changed_path_not_readable", path }],
    });
  });

  it("sends a folder's other files, and none that a move takes to or from a secret", async () => {
    const body = `export const value = { retries: 3, timeout: 200, key: "${SECRET}" };\n`;
    const f = await documented({
      files: {
        ...Object.fromEntries(Object.entries(secrets).map(([name, text]) => [`src/${name}`, text])),
        "src/plain.ts": body,
        "src/old-secret.ts": body.replace("retries", "attempts"),
      },
    });
    for (const [name, text] of Object.entries(secrets)) await f.write(`src/${name}`, `${text}x\n`);
    await f.remove("src/plain.ts");
    await f.write("src/credential-values.ts", body);
    await f.remove("src/old-secret.ts");
    await f.write("src/values.ts", body.replace("retries", "attempts"));
    await f.write("src/runtime.ts", "export const alive = false;\n");
    await f.commit("move the values");
    const finding = await folderFinding(f, "src", "src/runtime.ts");
    const { bundle } = await bundleOf(f, finding);
    expect(JSON.stringify(bundle)).not.toContain(SECRET);
    expect(bundle.changedPaths.map((change) => change.path)).toEqual(["src/runtime.ts"]);
    expect(bundle.coverage.status).toBe("ready");
    // Three secrets and two moves are left out, and the bundle says how many.
    expect(bundle.directories).toEqual([expect.objectContaining({ examined: 6, unread: 5 })]);
  });

  it.each([
    ["a removed code name", false, "docs/specs/api-token.md"],
    ["a relation suspicion", true, "docs/specs/api-token.md"],
    ["a removed code name", false, "docs/specs/security.md"],
    ["a relation suspicion", true, "docs/logs/format.md"],
  ])(
    "asks nothing when %s (queued: %s) raises %s, and names it",
    async (_cause, suspected, document) => {
      const kept = "export const keepThis = 1;\n";
      const f = await documented({
        files: {
          "src/loader.ts": `export function loadServiceKey() {}\n${kept}`,
          [document]: `# Service key\n\n${suspected ? "See `src/loader.ts`." : "Call `loadServiceKey` first."} ${SECRET}\n`,
        },
      });
      await f.write("src/loader.ts", kept);
      await f.commit("remove the loader");
      if (suspected) await f.queueSuspicion(document, "src/loader.ts");
      await f.plan({ [document]: { operation: "no_change_needed" } });
      await f.cycle();
      await f.cycle();
      expect(await f.providerCalls()).toEqual([]);
      const state = await readFreshnessCycleState(f.root);
      expect(
        Object.values(state.evidenceRecovery ?? {}).flatMap((item) => item.gaps ?? []),
      ).toEqual([{ reason: "document_not_readable", path: document }]);
      const status = await inspectDocumentFreshnessStatus(f.root, new Date(testNow()));
      expect(status.technicalRecovery?.gapCounts).toEqual({ document_not_readable: 1 });
      expect(status.unjudgedNames).toEqual({ status: "read", paths: [document] });
    },
  );

  it("sends the files of a folder that is only named like one", async () => {
    const f = await documented({
      folder: "design-tokens",
      files: { "design-tokens/size.ts": "export const size = 1;\n" },
    });
    await f.write("design-tokens/size.ts", "export const size = 2;\n");
    await f.commit("change a size");
    const finding = await folderFinding(f, "design-tokens", "design-tokens/size.ts");
    const { bundle } = await bundleOf(f, finding);
    expect(bundle.changedPaths.map((change) => change.path)).toEqual(["design-tokens/size.ts"]);
    expect(bundle.coverage.status).toBe("ready");
  });
});

describe("evidence under an uncommitted edit (ADR-1070)", () => {
  const CHANGED = "src/runtime.ts";
  const committed = "export const alive = false;\n";

  async function givenUp() {
    const f = await documented();
    await f.write(CHANGED, committed);
    await f.commit("change the runtime");
    await f.queueSuspicion(GUIDE, CHANGED);
    await f.plan({ [GUIDE]: { operation: "no_change_needed" } });
    await f.write(CHANGED, "export const alive = null;\n");
    await f.cycle();
    await f.cycle();
    return f;
  }
  const recovery = async (f: FreshnessFixture) =>
    (await inspectDocumentFreshnessStatus(f.root, new Date(testNow()))).technicalRecovery;

  it("says so once it is given up, and stays quiet while the edit is there", async () => {
    const f = await givenUp();
    expect(await recovery(f)).toMatchObject({
      pending: 0,
      exhausted: 1,
      gapCounts: { dependency_edited_in_checkout: 1 },
    });
    const [kept] = Object.values((await readFreshnessCycleState(f.root)).evidenceRecovery ?? {});
    expect(kept?.gaps).toEqual([{ reason: "dependency_edited_in_checkout", path: CHANGED }]);
    // Another edit starts a new cycle, and the finding is not tried again.
    await f.write("notes.txt", "a note\n");
    await f.cycle();
    const [still] = Object.values((await readFreshnessCycleState(f.root)).evidenceRecovery ?? {});
    expect(still).toEqual(kept);
    expect(await f.providerCalls()).toEqual([]);
  });

  it("asks again once the edit is gone", async () => {
    const f = await givenUp();
    expect(await f.providerCalls()).toEqual([]);
    await f.write(CHANGED, committed);
    await f.cycle();
    expect((await f.providerCalls()).length).toBeGreaterThan(0);
    expect((await recovery(f))?.exhausted).toBe(0);
  });

  it("reads a file with the checkout's own line endings as unchanged", async () => {
    const f = await documented({ files: { ".gitattributes": "*.ts text eol=crlf\n" } });
    await f.write(CHANGED, committed);
    await f.commit("change the runtime");
    await rm(resolve(f.root, CHANGED));
    await f.git(["checkout", "--", CHANGED]);
    expect(await readFile(resolve(f.root, CHANGED), "utf8")).toContain("\r\n");
    await f.queueSuspicion(GUIDE, CHANGED);
    await f.plan({ [GUIDE]: { operation: "no_change_needed" } });
    await f.cycle();
    expect((await f.providerCalls()).length).toBeGreaterThan(0);
  });

  it("does not take an edit that Git was told to overlook for the committed file", async () => {
    const f = await documented();
    const finding = await findingOf(f, "src", CHANGED);
    const bytes = await readFile(resolve(f.root, CHANGED));
    const { witness } = await captureFreshnessDependencies({
      root: f.root,
      finding,
      evidence: [{ path: CHANGED, hash: sha256(bytes) }],
    });
    expect(await freshnessDependencyDrift(f.root, witness!)).toEqual([]);
    await f.git(["update-index", "--skip-worktree", CHANGED]);
    await f.write(CHANGED, committed);
    expect(await freshnessDependencyDrift(f.root, witness!)).toEqual([
      { reason: "dependency_moved_on", path: CHANGED },
    ]);
  });

  it("tells an edit, a linked folder that is gone, and a new commit apart", async () => {
    const f = await documented({ files: { "lib/a.ts": "export const a = 1;\n" } });
    const observed = await findingOf(f, "src", CHANGED);
    const [change] = observed.connectedPathChanges;
    const { witness } = await captureFreshnessDependencies({
      root: f.root,
      finding: {
        ...observed,
        connectedPathChanges: [{ ...change!, path: CHANGED }],
        references: [{ ...observed.references[0]!, target: "lib" }],
      },
      evidence: [],
    });
    const drift = () => freshnessDependencyDrift(f.root, witness!);
    expect(await drift()).toEqual([]);
    await rm(resolve(f.root, "lib"), { recursive: true });
    expect(await drift()).toEqual([{ reason: "dependency_edited_in_checkout", path: "lib" }]);
    await f.write("lib/a.ts", "export const a = 1;\n");
    await f.write(CHANGED, committed);
    expect(await drift()).toEqual([{ reason: "dependency_edited_in_checkout", path: CHANGED }]);
    await f.commit("change the runtime");
    expect(await drift()).toEqual([{ reason: "dependency_moved_on", path: CHANGED }]);
  });
});

describe("a queue where one document never rests (ADR-1070)", () => {
  it("answers the quiet document although a safety document changes before every cycle", async () => {
    const f = await freshnessFixture(5);
    fixtures.push(f);
    const policyPath = resolve(f.root, ".lervo/knowledge/policy.yaml");
    const policy = JSON.parse(await readFile(policyPath, "utf8")) as Record<string, unknown>;
    await writeFile(
      policyPath,
      JSON.stringify({ ...policy, documentFreshness: { maximumCandidatesPerCycle: 1 } }),
    );
    const documents = { busy: "docs/specs/busy.md", quiet: "docs/specs/quiet.md" };
    await f.write("src/busy.ts", "export const value = 0;\n");
    await f.write("src/quiet.ts", "export const value = 0;\n");
    await f.write(documents.busy, "# Busy\n\nNever deploy without `src/busy.ts`.\n");
    await f.write(documents.quiet, "# Quiet\n\nThe part is `src/quiet.ts`.\n");
    await f.commit("document both");
    await f.plan({
      [documents.busy]: { operation: "no_change_needed" },
      [documents.quiet]: { operation: "no_change_needed" },
    });
    await f.write("src/quiet.ts", "export const value = 1;\n");
    await f.commit("change the quiet part");
    await f.queueSuspicion(documents.quiet, "src/quiet.ts");
    for (let count = 1; count <= 3; count += 1) {
      await f.write("src/busy.ts", `export const value = ${count};\n`);
      await f.commit("change the busy part");
      await f.queueSuspicion(documents.busy, "src/busy.ts");
      await f.cycle(new Date(testNow() + count * 60_000));
    }
    const asked = (await f.providerCalls())
      .filter((call) => call.task === "document_freshness_candidate")
      .map((call) => call.document);
    expect(asked[0]).toBe(documents.busy);
    expect(asked).toContain(documents.quiet);
    const candidates = await listFreshnessCandidates(f.root);
    expect(candidates.find((item) => item.documentPath === documents.quiet)).toBeDefined();
    expect(Object.keys((await readFreshnessCycleState(f.root)).turns ?? {}).sort()).toEqual([
      documents.busy,
      documents.quiet,
    ]);
  });

  it("shows in the status what kept the evidence from being whole", async () => {
    const f = await documented();
    // Git holds a link here, which is neither a file nor a folder the evidence can read.
    await rm(resolve(f.root, "src/runtime.ts"));
    await symlink("../docs", resolve(f.root, "src/runtime.ts"));
    await f.commit("put a link where the file was");
    await f.queueSuspicion(GUIDE, "src/runtime.ts");
    await f.cycle();
    const status = await inspectDocumentFreshnessStatus(f.root, new Date(testNow()));
    expect(status.technicalRecovery?.gapCounts).toEqual({
      changed_path_not_file_or_directory: 1,
    });
    expect(await f.providerCalls()).toEqual([]);
  });
});
