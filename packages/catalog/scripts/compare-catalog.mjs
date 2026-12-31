// The catalog comparison (ADE design system, "Governance"; ADR-0760). It builds this working tree's
// catalog and another revision's, shoots every section in light and dark in headless WebKit, and
// fails when a section both show differs or one the base shows is gone. A section only this tree
// shows is listed as new. Each differing section is written as a pair of shots for review.
//
//   pnpm --filter @lervo/catalog compare                          against origin/main
//   pnpm --filter @lervo/catalog compare --base <ref>
//   pnpm --filter @lervo/catalog compare --base-build <directory>  a catalog built before
/* global document -- handed to the page */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { buildCatalog, openCatalog, PACKAGE_ROOT, serve, webkit } from "./catalog-page.mjs";

const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
/** The packages a revision's catalog is built from, by name and folder. */
const SOURCES = new Map([
  ["@lervo/catalog", "packages/catalog"],
  ["@lervo/ui", "packages/ui"],
  ["@lervo/design-tokens", "packages/design-tokens"],
]);
const VIEWPORT = { width: 1200, height: 900 };
/** The most a revision's archive may weigh; the three packages passed Node's default of 1 MiB. */
const ARCHIVE_BYTES = 64 * 1024 * 1024;

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/**
 * The aliases that point a revision's catalog at that revision's design system packages: one per
 * entry of each package's `exports` map, so the revision builds with its own components and tokens.
 */
export function revisionAliases(tree) {
  return [...SOURCES]
    .filter(([name]) => name !== "@lervo/catalog")
    .flatMap(([name, folder]) => {
      const manifest = JSON.parse(readFileSync(join(tree, folder, "package.json"), "utf8"));
      return Object.entries(manifest.exports).map(([subpath, target]) => ({
        find: new RegExp(`^${escape(name + subpath.slice(1))}$`, "u"),
        replacement: join(tree, folder, target),
      }));
    });
}

/**
 * Builds the catalog of revision `ref` into `directory`. Its sources are written under this
 * package's `node_modules`, so they resolve React from here as the working tree's catalog does.
 */
async function buildRevision(ref, directory) {
  const git = (...args) =>
    execFileSync("git", args, { cwd: REPOSITORY_ROOT, maxBuffer: ARCHIVE_BYTES });
  try {
    git("cat-file", "-e", `${ref}:packages/catalog/package.json`);
  } catch {
    throw new Error(`${ref} has no packages/catalog; build its catalog and pass --base-build`);
  }
  const tree = join(PACKAGE_ROOT, "node_modules/.compare");
  rmSync(tree, { recursive: true, force: true });
  mkdirSync(tree, { recursive: true });
  try {
    const archive = git("archive", "--format=tar", ref, ...SOURCES.values());
    execFileSync("tar", ["-x", "-C", tree], { input: archive });
    await buildCatalog(directory, {
      root: join(tree, "packages/catalog"),
      alias: revisionAliases(tree),
    });
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

/**
 * The catalog's own sections. A section a shown component draws inside one is part of its shot,
 * not another section.
 */
const SECTIONS = "section:not(section section)";

/** Leaves only this one of the catalog's sections on the page. */
function showAlone(section, sections) {
  for (const other of document.querySelectorAll(sections))
    other.style.display = other === section ? "" : "none";
}

/**
 * Refuses sections the comparison could not tell apart. A section is known by its own id, never by
 * its place on the page, which moves when another section is added.
 */
export function requireOwnIds(ids) {
  for (const [index, id] of ids.entries()) {
    if (!id) throw new Error(`the catalog's section ${index + 1} has no id to compare it by`);
    if (ids.indexOf(id) !== index) throw new Error(`two catalog sections have the id ${id}`);
  }
}

/**
 * Every section of a built catalog, shot in light and dark, by `<mode>/<section id>`. Each is shot
 * without the others, so one that grows does not move the rest and change their shots too.
 */
async function shoot(browser, directory) {
  const site = await serve(directory);
  const shots = new Map();
  try {
    for (const mode of ["light", "dark"]) {
      const page = await openCatalog(browser, site, mode, VIEWPORT);
      const sections = await page.$$(SECTIONS);
      const ids = await Promise.all(sections.map((section) => section.getAttribute("id")));
      requireOwnIds(ids);
      for (const [index, section] of sections.entries()) {
        await section.evaluate(showAlone, SECTIONS);
        shots.set(`${mode}/${ids[index]}`, await section.screenshot({ animations: "disabled" }));
      }
      await page.close();
    }
  } finally {
    site.close();
  }
  return shots;
}

/** What differs between two sets of shots: the keys changed, gone, and new. */
export function differences(base, head) {
  return {
    changed: [...base.keys()].filter(
      (key) => head.has(key) && !head.get(key).equals(base.get(key)),
    ),
    gone: [...base.keys()].filter((key) => !head.has(key)),
    added: [...head.keys()].filter((key) => !base.has(key)),
  };
}

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((argument) => argument !== "--"),
    options: {
      base: { type: "string", default: "origin/main" },
      "base-build": { type: "string" },
      out: { type: "string" },
    },
  });
  const work = mkdtempSync(join(tmpdir(), "lervo-catalog-compare-"));
  try {
    const headBuild = join(work, "head");
    await buildCatalog(headBuild);
    let baseBuild = values["base-build"];
    if (baseBuild === undefined) {
      baseBuild = join(work, "base");
      await buildRevision(values.base, baseBuild);
    }
    const browser = await webkit().launch();
    let base;
    let head;
    try {
      base = await shoot(browser, baseBuild);
      head = await shoot(browser, headBuild);
    } finally {
      await browser.close();
    }
    if (base.size === 0 || head.size === 0)
      throw new Error(`no section was shot (base ${base.size}, this tree ${head.size})`);
    const { changed, gone, added } = differences(base, head);
    const against = values["base-build"] ?? values.base;
    if (changed.length > 0) {
      const out = resolve(values.out ?? mkdtempSync(join(tmpdir(), "lervo-catalog-shots-")));
      mkdirSync(out, { recursive: true });
      for (const key of changed) {
        const name = key.replace("/", "-");
        writeFileSync(join(out, `${name}-base.png`), base.get(key));
        writeFileSync(join(out, `${name}-head.png`), head.get(key));
        process.stdout.write(`CHANGED  ${key}\n`);
      }
      process.stdout.write(`the changed sections' shots are in ${out}\n`);
    }
    for (const key of gone) process.stdout.write(`GONE     ${key}\n`);
    for (const key of added) process.stdout.write(`NEW      ${key}\n`);
    process.stdout.write(
      `compared ${base.size} shots of ${against} with ${head.size} of this tree: ` +
        `${changed.length} changed, ${gone.length} gone, ${added.length} new\n`,
    );
    process.exitCode = changed.length + gone.length === 0 ? 0 : 1;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
