import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import { answeredCodeNames } from "../src/document-freshness-assessment-store.js";
import { observeDocumentFreshnessFindings } from "../src/document-freshness-observation.js";
import { sha256 } from "../src/integrity.js";

const DOCUMENT = "docs/specs/runtime.md";
const SOURCE = "src/runtime.ts";
const NAME = "admitFinding";
const OTHER = "rankFinding";
const NOW = new Date("2026-12-05T00:00:00.000Z");
const STATES = `# Runtime\n\nThe stage calls \`${NAME}\`.\n`;
const holds = (name: string) => `export function ${name}() {}\n`;

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

/** A repository whose document states names that `SOURCE` held and no longer holds. */
async function repository() {
  const root = await mkdtemp(join(tmpdir(), "lervo-name-findings-"));
  directories.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_codenamefindings" }));
  const write = async (path: string, text: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), text);
  };
  const commit = async (path: string, text: string) => {
    await write(path, text);
    git("add", "-A");
    git("commit", "-q", "-m", "change");
    return git("rev-parse", "HEAD");
  };
  await write(SOURCE, holds(NAME));
  const written = await commit(DOCUMENT, STATES);
  await commit(SOURCE, "export const quiet = 1;\n");
  const observe = async () => {
    const observed = await observeDocumentFreshnessFindings({ repositoryRoot: root, now: NOW });
    return {
      ...observed,
      finding: observed.findings.find((finding) => finding.documentPath === DOCUMENT),
    };
  };
  return { root, git, write, commit, written, observe };
}

describe("ADR-1066 a document that states a removed code name is a finding", () => {
  it("raises it with the name, its line, the source that held it, and the commit that wrote it", async () => {
    const repo = await repository();
    const { finding, complete, codeNames } = await repo.observe();
    expect(finding).toMatchObject({
      reasons: ["code_name_removed"],
      sources: ["code_name_missing"],
      removedNames: [{ name: NAME, line: 3, heldIn: SOURCE, writtenIn: repo.written }],
    });
    expect({ complete, codeNames }).toEqual({
      complete: true,
      codeNames: { status: "read", waitingDocuments: 0, undatedNames: 0 },
    });
  });

  it("drops it when a source holds the name again", async () => {
    const repo = await repository();
    await repo.commit("src/again.ts", holds(NAME));
    expect((await repo.observe()).finding).toBeUndefined();
  });

  it("reads the working bytes: a line that no longer states the name asks nothing", async () => {
    const repo = await repository();
    await repo.write(DOCUMENT, "# Runtime\n\nThe stage chooses a finding.\n");
    expect((await repo.observe()).finding).toBeUndefined();
  });

  it("takes an answer only for the same document at the same bytes", () => {
    const record = (documentPath: string, text: string, ...answeredNames: string[]) =>
      ({
        receiptHash: sha256(text),
        assessment: { documentPath, documentHash: sha256(text), answeredNames },
      }) as unknown as Parameters<typeof answeredCodeNames>[0][number];
    const records = [record(DOCUMENT, STATES, NAME), record("docs/specs/other.md", STATES, OTHER)];
    expect(answeredCodeNames(records, DOCUMENT, sha256(STATES))).toEqual([NAME]);
    expect(answeredCodeNames(records, DOCUMENT, sha256(`${STATES}More.\n`))).toEqual([]);
  });

  it("is not complete while documents wait to be dated", async () => {
    const repo = await repository();
    // Every look at the clock is a minute after the last, so no document is dated in time.
    let clock = NOW.getTime();
    const ticking = vi.spyOn(Date, "now").mockImplementation(() => (clock += 60_000));
    const waiting = await repo.observe().finally(() => ticking.mockRestore());
    expect(waiting.codeNames).toMatchObject({ status: "read", waitingDocuments: 1 });
    expect(waiting.complete).toBe(false);
    expect(await repo.observe()).toMatchObject({ complete: true, finding: { removedNames: [{}] } });
  });

  it("is not complete when the check could not read the repository", async () => {
    const repo = await repository();
    const blob = repo.git("rev-parse", `HEAD:${SOURCE}`);
    await rm(join(repo.root, ".git/objects", blob.slice(0, 2), blob.slice(2)), { force: true });
    const { complete, codeNames, finding } = await repo.observe();
    expect(finding).toBeUndefined();
    expect(complete).toBe(false);
    expect(codeNames).toMatchObject({
      status: "unavailable",
      reasonCode: "freshness_code_names_unreadable",
    });
  });
});
