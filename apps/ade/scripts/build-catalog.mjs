// Compiles the message catalog to ICU ASTs, so the interface ships no message parser, and writes
// it as one compiled catalog for the start screen and one for each lazily loaded view, so a view's
// messages load with its chunk (ADE performance, "Size"). A test fails when a committed compiled
// catalog is stale.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";

import { splitMessages } from "./catalog-split.mjs";

const execute = promisify(execFile);
const root = resolve(import.meta.dirname, "..");

/** `locale`'s whole catalog, compiled. */
async function compileMessages(locale) {
  const staging = await mkdtemp(join(tmpdir(), "lervo-ade-catalog-"));
  try {
    const compiled = join(staging, `${locale}.json`);
    await execute(resolve(root, "node_modules/.bin/formatjs"), [
      "compile",
      resolve(root, `src/i18n/messages.${locale}.json`),
      "--ast",
      "--out-file",
      compiled,
    ]);
    return JSON.parse(await readFile(compiled, "utf8"));
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** Why a message has no catalog to load from, as a line a person can act on. */
function describeUncovered({ id, module }) {
  return module === null
    ? `${id}: no module the interface loads uses it`
    : `${id}: ${relative(root, module)} loads on first use without a catalog; load it with withMessages`;
}

/**
 * Compiles `locale`'s catalog into `outDirectory` as `<catalog>.json` files, and leaves no other
 * compiled catalog there.
 */
export async function compileCatalog(locale, outDirectory) {
  const compiled = await compileMessages(locale);
  const { catalogs, uncovered } = splitMessages(
    resolve(root, "src/main.tsx"),
    Object.keys(compiled),
  );
  if (uncovered.length > 0)
    throw new Error(`Messages without a catalog:\n${uncovered.map(describeUncovered).join("\n")}`);
  await mkdir(outDirectory, { recursive: true });
  const written = new Set();
  for (const [catalog, ids] of Object.entries(catalogs)) {
    const messages = Object.fromEntries(ids.map((id) => [id, compiled[id]]));
    await writeFile(
      join(outDirectory, `${catalog}.json`),
      `${JSON.stringify(messages, null, 2)}\n`,
    );
    written.add(`${catalog}.json`);
  }
  for (const name of await readdir(outDirectory))
    if (name.endsWith(".json") && !written.has(name)) await rm(join(outDirectory, name));
}

if (import.meta.url === `file://${process.argv[1]}`)
  await compileCatalog("en", resolve(root, "src/i18n/generated/en"));
