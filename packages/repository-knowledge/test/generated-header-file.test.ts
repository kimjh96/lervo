import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { pathsFreeOrGenerated } from "../src/generated-header-file.js";

const HEADER = "<!-- lervo:generated test-v1 -->";
let root: string | undefined;
afterEach(async () => {
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

it("vouches only for a free place and for a file that begins with the header", async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-generated-header-"));
  const at = (name: string): string => resolve(root!, name);
  await writeFile(at("page.md"), `${HEADER}\n# Page\n`);
  await writeFile(at("empty.md"), "");
  await writeFile(at("longer.md"), `${HEADER} and more\n`);
  await writeFile(at("mine.md"), `# Mine\n${HEADER}\n`);
  await symlink(at("page.md"), at("link.md"));
  await mkdir(at("folder.md"));
  // Nobody writes to the pipe, so an open that waited for a writer would never end.
  execFileSync("mkfifo", [at("pipe.md")]);
  const asked = (...names: string[]): boolean => pathsFreeOrGenerated(names.map(at), HEADER);
  expect(asked("page.md", "free.md", "no/folder.md")).toBe(true);
  const others = ["empty.md", "longer.md", "mine.md", "link.md", "folder.md", "pipe.md"];
  for (const name of [...others, "page.md/below.md"])
    expect([name, asked("page.md", name)]).toEqual([name, false]);
});
