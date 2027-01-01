// What a recorded inspection may leave out, asked of the function that decides it (ADR-1191). The
// recording and the reading of an entry are tested with the command line program.
import { lervoRelativePaths } from "@lervo/project";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  answerApartFromCode,
  answerStandsApartFromCode,
  revisionApartFromCode,
} from "../src/answer-apart-from-code.js";
import { documentFreshnessAssessmentStatePath } from "../src/document-freshness-assessment-store.js";
import {
  scanConfiguredKeepingFiles,
  type RepositoryKnowledgeScan,
  type RepositorySourceUnitIdentity,
} from "../src/index.js";
import { files, removeRepositories, repository, write } from "./followed-scan-fixture.js";

const CODE = "src/main.ts";
const DOCUMENT = "docs/guide.md";
const EARLIER_HASH = `sha256:${"0".repeat(64)}`;

type Scan = RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
type Inventoried = Pick<Scan["sources"][number], "path" | "kind" | "contentHash">;

let root: string;
let scan: Scan;
beforeEach(async () => {
  root = await repository();
  ({ scan } = await scanConfiguredKeepingFiles(root));
});
afterEach(removeRepositories);

/** What the answer rests on once the inventory on disk holds `sources`. */
async function askedWith(sources: readonly Inventoried[]) {
  await write(root, lervoRelativePaths.knowledgeInventory, JSON.stringify({ sources }));
  return answerApartFromCode({ repositoryRoot: root, scan, generationAsked: true });
}

const withEarlier = (...paths: string[]): Inventoried[] =>
  scan.sources.map((source) =>
    paths.includes(source.path) ? { ...source, contentHash: EARLIER_HASH } : source,
  );

it("leaves out no code where nothing shows that the knowledge is of other sources", async () => {
  expect(files[CODE]).toBeDefined();
  expect(await askedWith(scan.sources)).toBeNull();
});

it("leaves out no code where the inventory does not say what it is of", async () => {
  await write(root, lervoRelativePaths.knowledgeInventory, '{ "sources": [');
  expect(
    await answerApartFromCode({ repositoryRoot: root, scan, generationAsked: true }),
  ).toBeNull();
});

it("keeps the code file that shows it, with the hash the knowledge was made from", async () => {
  expect(await askedWith(withEarlier(CODE))).toMatchObject({
    outdatedBy: { path: CODE, contentHash: EARLIER_HASH },
  });
});

it("does not stand, or tell what it rests on, while the settled answers cannot be read", async () => {
  const apart = (await askedWith(withEarlier(CODE)))!;
  const stands = () =>
    answerStandsApartFromCode(apart, { repositoryRoot: root, checkoutRoot: root, files });
  expect(await stands()).toBe(true);
  // Cut off, and no history holds the answers.
  await write(root, documentFreshnessAssessmentStatePath, '{ "records": [');
  expect(await stands()).toBe(false);
  await expect(askedWith(withEarlier(CODE))).rejects.toMatchObject({
    code: "settled_answers_unreadable",
  });
});

it("needs no code file where a document shows it too", async () => {
  expect(await askedWith(withEarlier(CODE, DOCUMENT))).toMatchObject({ outdatedBy: null });
});

it.each([
  ["a code file", CODE, true],
  ["a code file whose bytes a scan reads", "src/read.ts", false],
  ["a document", DOCUMENT, false],
  ["a script of a skill", ".agents/skills/release/run.py", false],
  ["a script in Lervo's folder", ".lervo/hooks/check.ts", false],
])("leaves the bytes of %s out of the revision: %s, %s", (_what, path, leftOut) => {
  const held = { ...files, [path]: EARLIER_HASH };
  const revision = (of: Readonly<Record<string, string>>) =>
    revisionApartFromCode(of, ["src/read.ts"]);
  expect(revision({ ...held, [path]: `${EARLIER_HASH}1` }) === revision(held)).toBe(leftOut);
});
