import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, expect, it } from "vitest";

import { noteKeptFoldWrite, readKeptFoldFile, writeKeptFoldFile } from "../src/kept-fold-file.js";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function directory(): string {
  const created = mkdtempSync(join(tmpdir(), "lervo-kept-fold-"));
  directories.push(created);
  return created;
}

/** Installs `content` at `path` as a release does: a new file renamed over the last. */
function install(path: string, content: string): void {
  writeFileSync(`${path}.next`, content);
  renameSync(`${path}.next`, path);
}

it("keeps no fold from a process whose fold modules were replaced by an install (pli_d5b8519c)", () => {
  // A process started before an install folds with the code it loaded; a fold it kept would carry
  // that code's identity, which the installed code ignores, and would replace the one the
  // installed code kept, so the next work command would fold every work event again.
  const root = directory();
  const module = join(root, "fold-module.js");
  install(module, "export const release = 1;\n");
  const source = { modules: [pathToFileURL(module).href], rules: null };
  const path = join(root, "fold.json");
  const ledger = { kept: new Set(["first"]) };
  expect(writeKeptFoldFile(path, source, { seq: 1 }, ledger)).toBe("kept");
  const kept = readFileSync(path, "utf8");

  install(module, "export const release = 2;\n");
  expect(writeKeptFoldFile(path, source, { seq: 2 }, { kept: new Set(["second"]) })).toBe(
    "superseded",
  );
  expect(readFileSync(path, "utf8")).toBe(kept);
  // What this process kept before the install still reads in it, as its own code's fold.
  expect(readKeptFoldFile(path, source)?.fields.seq).toBe(1);
  // A superseded write is no refusal: the installed code keeps its own fold, so nothing is noted.
  const note = join(root, "fold-unkept.json");
  noteKeptFoldWrite(note, "superseded", 2);
  expect(existsSync(note)).toBe(false);
});

it("keeps no fold that a fold module is missing for", () => {
  const root = directory();
  const source = { modules: [pathToFileURL(join(root, "missing.js")).href], rules: null };
  expect(writeKeptFoldFile(join(root, "fold.json"), source, { seq: 1 }, {})).toEqual({
    reason: "no_code_identity",
    bytes: null,
    code: null,
  });
});
