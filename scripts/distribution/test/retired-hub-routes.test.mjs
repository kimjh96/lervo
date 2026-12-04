import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { findRetiredHubRoutes, RETIRED_HUB_ROUTES } from "../lib/retired-hub-routes.mjs";

const directories = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function bundle(files) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-retired-hub-routes-"));
  directories.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(resolve(root, path, ".."), { recursive: true });
    await writeFile(resolve(root, path), content);
  }
  return root;
}

it("finds each retired Hub route in a built script, at any depth", async () => {
  const root = await bundle(
    Object.fromEntries(
      RETIRED_HUB_ROUTES.map((route, index) => [
        `${index % 2 === 0 ? "" : "chunks/"}part-${index}.js`,
        `fetch(new URL("${route}/prj_x", base));\n`,
      ]),
    ),
  );
  expect(await findRetiredHubRoutes(root)).toEqual([
    { file: "chunks/part-1.js", route: RETIRED_HUB_ROUTES[1] },
    { file: "chunks/part-3.js", route: RETIRED_HUB_ROUTES[3] },
    { file: "part-0.js", route: RETIRED_HUB_ROUTES[0] },
    { file: "part-2.js", route: RETIRED_HUB_ROUTES[2] },
  ]);
});

it("passes a bundle without the routes and ignores files that are not scripts", async () => {
  const root = await bundle({
    "bin.js": 'console.log("v1/knowledge/query");\n',
    "bin.d.ts": `// ${RETIRED_HUB_ROUTES[0]}\n`,
    "bin.js.map": `{"sources":["${RETIRED_HUB_ROUTES[1]}"]}\n`,
  });
  expect(await findRetiredHubRoutes(root)).toEqual([]);
});
