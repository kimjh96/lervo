import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterAll, beforeAll, expect, it } from "vitest";

const run = promisify(execFile);
const repositoryRoot = resolve(import.meta.dirname, "../../..");
const { build } = createRequire(resolve(repositoryRoot, "packages/schemas/package.json"))(
  "esbuild",
);

/** What one process makes of its copy of a repository: its locale, the plan, and every file. */
const PROCESS = `
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { applyKnowledgeMigrationPlan, createKnowledgeMigrationPlan } from "@lervo/repository-knowledge";
const root = process.argv[2];
const migration = await createKnowledgeMigrationPlan({ repositoryRoot: root });
const { repositoryRoot, ...plan } = migration;
await applyKnowledgeMigrationPlan(migration, new Date("2026-10-01T00:00:00Z"), () => undefined);
const files = {};
for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
  const path = join(entry.parentPath, entry.name);
  if (entry.isFile() && !relative(root, path).startsWith(".git/"))
    files[relative(root, path)] = await readFile(path, "utf8");
}
process.stdout.write(JSON.stringify({
  locale: new Intl.Collator().resolvedOptions().locale,
  plan,
  files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))),
}));
`;
/** Korean puts "가" first, Czech puts "ch" after "h", and Danish puts "aa" last. */
const NAMES = ["가", "나", "a", "aa", "ch", "ci", "h", "i", "ll", "lz", "th", "tz", "y", "z", "ä"];

let folder;
let program;
let repository;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "lervo-one-order-"));
  program = join(folder, "process.mjs");
  await build({
    absWorkingDir: repositoryRoot,
    stdin: { contents: PROCESS, resolveDir: resolve(repositoryRoot, "apps/cli"), loader: "ts" },
    outfile: program,
    bundle: true,
    format: "esm",
    platform: "node",
    mainFields: ["module", "main"],
    tsconfig: resolve(repositoryRoot, "tsconfig.json"),
    banner: {
      js: 'import { createRequire as r } from "node:module"; const require = r(import.meta.url);',
    },
    logLevel: "error",
  });
  repository = join(folder, "repository");
  for (const name of NAMES)
    for (const [path, content] of [
      [`docs/adr/${name}.md`, `# Decision ${name}\n\nSee [the notes](../${name}/notes.md).\n`],
      [`docs/${name}/notes.md`, `# Notes ${name}\n\nThe notes of ${name}.\n`],
      [`src/${name}.ts`, `export const name = "${name}";\n`],
      [`packages/${name}/package.json`, `{ "name": "@names/${name}", "version": "1.0.0" }\n`],
      [`docs/instructions/${name}.md`, `# Rule ${name}\n\nKeep ${name}.\n`],
      [
        `.agents/skills/${name}x/SKILL.md`,
        `---\nname: ${name}x\ndescription: Do ${name}.\n---\n\n# ${name}\n`,
      ],
    ]) {
      await mkdir(dirname(join(repository, path)), { recursive: true });
      await writeFile(join(repository, path), content);
    }
  await run("git", ["init", "--quiet"], { cwd: repository });
  await applyInitPlan(await createInitPlan({ root: repository, projectId: "prj_oneorder" }));
}, 120_000);
afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

async function processIn(locale) {
  const root = join(folder, locale);
  await cp(repository, root, { recursive: true });
  const { stdout } = await run(process.execPath, [program, root], {
    env: { ...process.env, LANG: locale, LC_ALL: locale },
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

it("generates the same files in processes of another locale", async () => {
  const [english, ...others] = await Promise.all(
    ["en_US.UTF-8", "ko_KR.UTF-8", "cs_CZ.UTF-8", "da_DK.UTF-8"].map(processIn),
  );
  // Processes of one locale would prove nothing.
  expect([english, ...others].map(({ locale }) => locale)).toEqual([
    "en-US",
    "ko-KR",
    "cs-CZ",
    "da-DK",
  ]);
  expect(english.plan.status).toBe("ready");
  // Generated files are named by hashes. Some of these names must be among those that another
  // locale puts elsewhere, or the order of the plan's operations would go untried.
  const paths = english.plan.operations.map(({ path }) => path);
  const inLocale = (locale) => [...paths].sort(new Intl.Collator(locale).compare);
  expect(inLocale("da-DK")).not.toEqual(inLocale("en-US"));
  const pages = Object.keys(english.files).filter((path) => path.startsWith("docs/knowledge/"));
  expect(pages.length).toBeGreaterThan(0);
  for (const { locale, plan, files } of others) {
    for (const [path, content] of Object.entries(english.files))
      expect([locale, path, files[path]]).toEqual([locale, path, content]);
    expect(Object.keys(files)).toEqual(Object.keys(english.files));
    expect([locale, plan]).toEqual([locale, english.plan]);
  }
}, 120_000);
