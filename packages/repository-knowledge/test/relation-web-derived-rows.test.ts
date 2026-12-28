import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openSqliteDatabase, SQLITE_BUSY_TIMEOUT_MS } from "@lervo/sqlite-connection";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";

import { readRecordRoots, repositoryRecordRoots } from "../src/document-record-roots.js";
import {
  documentLinksOf,
  documentsLeftOutAt,
  governingDocumentsFor,
  governingIndexFromRelationWeb,
  nearestGoverningLevelFor,
  readGoverningIndex,
  readRelationWebStore,
  refreshRelationWeb,
  relationWebTaxonomy,
  REPOSITORY_KNOWLEDGE_POLICY_PATH,
  RELATION_WEB_STATE_PATH,
  writeRelationWebStore,
} from "../src/index.js";
import { refreshRelationWebOfChange } from "../src/relation-web-change-refresh.js";

const CODE = ["src/a.ts", "src/deep/b.ts", "src/deep/c.ts", "lib/d.ts", "constructor"];
const FOLDERS = ["docs/decisions", "docs/specs", "docs/evidence", "docs/roadmap", "notes"];
const DECISIONS = ["0001-a", "0001-b", "0002-c", "0003-d", "0004-e"].map(
  (name) => `docs/decisions/${name}.md`,
);
const DOCUMENTS = [
  ...FOLDERS.flatMap((folder) => [`${folder}/first.md`, `${folder}/second.md`]),
  ...DECISIONS,
];
/** Files that come and go, so links to them and to their folders break and mend. */
const PASSING = ["assets/one.txt", "assets/deep/two.txt", "src/deep/b.ts"];
const NAMED = [...CODE, "src/", "src/deep/", "lib/", "docs/other.md"];
const LINKED = [...DOCUMENTS, ...PASSING, "assets", "assets/deep", "docs", "gone.md"];

let top: string;
let root: string;
/** A checkout whose project is at its top, or in the folder `below` it. */
async function start(below = ""): Promise<void> {
  top = await mkdtemp(resolve(tmpdir(), "lervo-governing-store-"));
  root = resolve(top, below);
  await mkdir(root, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: top });
  for (const path of CODE) await put(path, "code\n");
  for (const folder of FOLDERS) await put(`${folder}/first.md`, "# First\n\n`src/a.ts` `src/`\n");
  git("add", "-A");
  git("commit", "-qm", "first");
}
beforeEach(() => start());
afterEach(() => rm(top, { recursive: true, force: true }));

function git(...args: string[]): string {
  const identity = ["-c", "user.name=Developer", "-c", "user.email=author@example.com"];
  return execFileSync("git", [...identity, ...args], { cwd: root, encoding: "utf8" });
}

async function put(path: string, content: string): Promise<void> {
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  await writeFile(resolve(root, path), content);
}

const store = () => resolve(root, RELATION_WEB_STATE_PATH);

/** A minute later, a file's stamp can vouch that it was not written since. */
async function refresh(way: "whole" | "change", minutes = 1): Promise<void> {
  const now = new Date(Date.now() + minutes * 60_000);
  const done =
    way === "whole"
      ? await refreshRelationWeb(root, { commands: "stored", now })
      : await refreshRelationWebOfChange(root, {
          now,
          change: { changedPaths: [], deletedPaths: [] },
        });
  expect(done).not.toHaveProperty("failure");
}

function database(path: string) {
  return openSqliteDatabase(path, { busyTimeoutMs: SQLITE_BUSY_TIMEOUT_MS });
}

/** Every derived row, in an order that does not say when it was written. */
function derived(path: string) {
  const open = database(path);
  try {
    const all = (sql: string) =>
      (open.prepare(sql).all() as Record<string, unknown>[]).map((row) => ({ ...row }));
    return {
      governed: all("SELECT path FROM governed_paths ORDER BY path"),
      documents: all("SELECT * FROM link_documents ORDER BY path"),
      links: all("SELECT * FROM link_rows ORDER BY source, line, target"),
      broken: all("SELECT * FROM broken_links ORDER BY path, line, target"),
      missing: all("SELECT * FROM missing_backlinks ORDER BY target, path"),
    };
  } finally {
    open.close();
  }
}

/** What a store that never saw an earlier state derives from the same web and files. */
async function derivedAlone() {
  const alone = resolve(root, ".lervo/state/alone.sqlite");
  const web = readRelationWebStore(store())!;
  const links = new Map(
    await Promise.all(
      [...web.documents.values()].map(async ({ path, contentHash }) => {
        const content = await readFile(resolve(root, path), "utf8");
        return [path, { contentHash, links: documentLinksOf({ path, content }) }] as const;
      }),
    ),
  );
  const recordRoots = await readRecordRoots(root, await relationWebTaxonomy(root));
  const facts = { files: new Map(), basis: null, links, recordRoots };
  writeRelationWebStore(alone, web, new Date().toISOString(), "keep", facts);
  const rows = derived(alone);
  await rm(alone);
  return rows;
}

/** What the store says of each path alone is what the index over the whole stored web says. */
async function expectWholeGoverningAnswers(): Promise<void> {
  const web = readRelationWebStore(store())!;
  const roots = await repositoryRecordRoots(root, await relationWebTaxonomy(root));
  const whole = governingIndexFromRelationWeb(web, roots);
  const documents = [...web.documents.keys()];
  const names = Object.keys(whole.entries);
  for (const path of [...CODE, "src/deep", "src/none.ts"]) {
    const part = readGoverningIndex(root, { paths: [path], documents })!;
    const answers = (index: typeof whole) => ({
      path,
      governing: governingDocumentsFor(index, path),
      nearest: nearestGoverningLevelFor(index, path),
      leftOut: documentsLeftOutAt(index, path),
      canon: documents.filter((document) => index.documents.includes(document)),
    });
    expect(answers(part)).toEqual(answers(whole));
    expect(part.governed.total).toBe(names.length);
    for (const [level, count] of Object.entries(part.governed.within))
      expect({ level, count }).toEqual({
        level,
        count: names.filter((name) => name === level || name.startsWith(`${level}/`)).length,
      });
  }
}

const governing = (path = "src/a.ts") =>
  governingDocumentsFor(readGoverningIndex(root, { paths: [path] })!, path);

/** A repeatable choice, so a failing round can be run again. */
function chooser(seed: number) {
  let state = seed;
  return (bound: number) => {
    state = (state * 48271) % 2147483647;
    return state % bound;
  };
}

/** One random edit of the checkout. */
async function edit(choose: (bound: number) => number, round: number): Promise<void> {
  const pick = <T>(items: readonly T[]) => items[choose(items.length)]!;
  const some = (items: readonly string[], most: number) =>
    Array.from({ length: choose(most) }, () => pick(items));
  // Half the edits meet the few decision records, whose headers name one another.
  const path = pick(choose(2) === 0 ? DECISIONS : DOCUMENTS);
  const act = choose(12);
  if (act === 0) await rm(resolve(root, path), { force: true });
  else if (act === 1)
    await rename(resolve(root, path), resolve(root, `notes/moved-${round}.md`)).catch(() => {});
  else if (act === 2) await put(pick(PASSING), "passing\n");
  else if (act === 3) await rm(resolve(root, pick(PASSING)), { force: true });
  else {
    const header = ["Amends", "Amends", "Amended by", "Supersedes"].flatMap((key) =>
      some([...DECISIONS.map((to) => `[it](/${to})`), "ADR-0001", "ADR-0002", "ADR-0003"], 3).map(
        (target) => `${key}: ${target}`,
      ),
    );
    await put(
      path,
      [
        "# Title",
        [
          "",
          ...some(
            [
              "Status: `accepted`",
              "Status: `accepted`",
              "Status: `proposed`",
              "Status: `superseded`",
            ],
            2,
          ),
        ],
        header,
        "",
        some(NAMED, 4).map((name) => `\`${name}\` text\n`),
        some(LINKED, 5).map((target) => `[link](/${target})\n`),
      ]
        .flat(2)
        .join("\n"),
    );
  }
}

describe("the rows derived from the stored web", () => {
  for (const [seed, below] of [
    [11, ""],
    [23, ""],
    [37, "projects/one"],
    [41, "projects/one"],
  ] as const)
    it(`are those of a store built from nothing, after any edit (${seed}, "${below}")`, async () => {
      if (below !== "") {
        await rm(top, { recursive: true });
        await start(below);
      }
      const choose = chooser(seed);
      await refresh("whole");
      const seen = { governed: 0, broken: 0, orphans: 0, missing: 0 };
      for (let round = 0; round < 40; round += 1) {
        await edit(choose, round);
        if (choose(3) === 0) await edit(choose, round);
        if (choose(3) === 0) {
          git("add", "-A");
          git("commit", "-qm", "round", "--allow-empty");
        }
        await refresh(choose(8) === 0 ? "whole" : "change", choose(4) === 0 ? 0 : 1);
        const rows = derived(store());
        expect({ round, ...rows }).toEqual({ round, ...(await derivedAlone()) });
        if (round % 4 === 0) await expectWholeGoverningAnswers();
        seen.governed += rows.governed.length;
        seen.broken += rows.broken.length;
        seen.orphans += rows.documents.filter((row) => row["orphan"] === 1).length;
        seen.missing += rows.missing.length;
      }
      // Rounds in which nothing is found would compare nothing.
      expect(Object.entries(seen).filter(([, count]) => count <= 10)).toEqual([]);
    }, 120_000);

  it("keeps the first sixteen documents of a path and counts the rest", async () => {
    for (let number = 10; number < 30; number += 1)
      await put(`docs/specs/s${number}.md`, "# Spec\n\n`src/a.ts`\n");
    await refresh("whole");
    await rm(resolve(root, "docs/specs/s10.md"));
    await refresh("change");
    await expectWholeGoverningAnswers();
    const part = readGoverningIndex(root, { paths: ["src/a.ts"] })!;
    expect(documentsLeftOutAt(part, "src/a.ts").map(({ reason }) => reason)).toContain("path_full");
  });

  it("follow the record folders the policy declares, and keep the last ones when it does not read", async () => {
    await applyInitPlan(await createInitPlan({ root, projectId: "prj_governing" }));
    // Only the notes name this file, so whether anything governs it hangs on them alone.
    await put("notes/first.md", "# First\n\n`src/a.ts` `lib/d.ts`\n");
    await refresh("whole");
    const named = () => readGoverningIndex(root, { paths: ["lib/d.ts"] })!.governed.within;
    expect(governing()).toContain("notes/first.md");
    expect(named()).toMatchObject({ "lib/d.ts": 1 });
    const policy = resolve(root, REPOSITORY_KNOWLEDGE_POLICY_PATH);
    const { documentFreshness, ...rest } = parse(await readFile(policy, "utf8"));
    await writeFile(
      policy,
      stringify({ ...rest, documentFreshness: { ...documentFreshness, recordRoots: ["notes"] } }),
    );
    await refresh("change");
    expect(governing()).not.toContain("notes/first.md");
    expect(named()).toMatchObject({ "lib/d.ts": 0 });
    await writeFile(policy, "schemaVersion: [\n");
    await put("docs/specs/first.md", "# First\n\nNothing.\n");
    await refresh("change");
    expect(governing()).not.toContain("notes/first.md");
    expect(governing()).not.toContain("docs/specs/first.md");
    await refresh("whole");
    expect(governing()).not.toContain("notes/first.md");
  });

  it("count a back-link again when another record takes or leaves the number that names it", async () => {
    const [first, second] = ["docs/decisions/0007-one.md", "docs/decisions/0007-two.md"];
    await put("docs/specs/s.md", "# Spec\n\nStatus: `accepted`\nRelated: ADR-0007\n");
    await put(first!, "# One\n\nStatus: `accepted`\nAmends: [it](../specs/s.md)\n");
    const missing = async () => {
      await refresh("change");
      const rows = derived(store());
      expect(rows).toEqual(await derivedAlone());
      return rows.missing;
    };
    await refresh("whole");
    expect(await missing()).toEqual([]);
    await put(second!, "# Two\n\nStatus: `accepted`\n");
    expect(await missing()).toEqual([{ path: first, target: "docs/specs/s.md" }]);
    await rm(resolve(root, second!));
    git("add", "-A");
    expect(await missing()).toEqual([]);
  });

  it("follow a file that was edited at one look and removed at the next", async () => {
    await put("docs/specs/first.md", "# First\n\n[a](../../src/a.ts)\n");
    git("add", "-A");
    git("commit", "-qm", "link");
    await refresh("whole");
    await put("src/a.ts", "more\n");
    await refresh("change");
    expect(derived(store()).broken).toEqual([]);
    // Git names the same path both times, and no document was written.
    git("rm", "-qf", "src/a.ts");
    await refresh("change");
    expect(derived(store()).broken).toMatchObject([{ target: "src/a.ts" }]);
    expect(derived(store())).toEqual(await derivedAlone());
  });

  it("are unknown after an earlier release wrote the web, until the next refresh", async () => {
    await refresh("whole");
    const open = database(store());
    // An earlier release writes its build and the rows, and knows of nothing derived.
    open.exec("UPDATE meta SET value = '2020-01-01T00:00:00.000Z' WHERE key = 'builtAt'");
    open.exec(
      "UPDATE meta SET value = json_set(value, '$.builtAt', '2020-01-01T00:00:00.000Z') WHERE key = 'changeBasis'",
    );
    open.exec("DELETE FROM edges WHERE to_node = 'path:src/deep/b.ts'");
    open.close();
    expect(readGoverningIndex(root, { paths: ["src/a.ts"] })).toBeNull();
    await refresh("change");
    expect(derived(store())).toEqual(await derivedAlone());
    await expectWholeGoverningAnswers();
  });

  it("are unknown without a stored web, and with one written without its facts", async () => {
    const asked = { paths: ["src/a.ts"] };
    expect(readGoverningIndex(root, asked)).toBeNull();
    await refresh("whole");
    const web = readRelationWebStore(store())!;
    writeRelationWebStore(store(), web, new Date().toISOString(), "keep");
    expect(readGoverningIndex(root, asked)).toBeNull();
  });

  it("write nothing when the checkout is as the stored web has it", async () => {
    await refresh("whole");
    // A minute later the files' stamps can vouch for them, and that is written once.
    const look = (minutes: number) =>
      refreshRelationWebOfChange(root, {
        now: new Date(Date.now() + minutes * 60_000),
        change: { changedPaths: [], deletedPaths: [] },
      });
    await look(1);
    const open = database(store());
    const written = () => open.prepare("PRAGMA data_version").get();
    const before = written();
    expect(await look(2)).toHaveProperty("web");
    expect(written()).toEqual(before);
    await put("assets/one.txt", "new\n");
    await look(3);
    expect(written()).not.toEqual(before);
    open.close();
  });
});
