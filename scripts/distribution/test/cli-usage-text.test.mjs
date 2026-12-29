import { createRequire } from "node:module";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { cliUsageTextPlugin } from "../lib/cli-usage-text.mjs";

const { build } = createRequire(new URL("../../../apps/cli/package.json", import.meta.url))(
  "esbuild",
);

const roots = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function folder(files) {
  const root = await mkdtemp(join(tmpdir(), "lervo-usage-text-"));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

const command = "export const runUsage: string = `lervo run ${limit}`;\n";
const repository = (usage) =>
  folder({
    "apps/cli/src/cli-usage.ts": usage,
    "apps/cli/src/run-command.ts": `import { readFileSync } from "node:fs";\nimport { limit } from "limits";\nvoid readFileSync;\n${command}`,
    // A package only the CLI's own folder can reach, and an older compiled usage.
    "apps/cli/node_modules/limits/package.json": '{ "name": "limits", "exports": "./index.cjs" }',
    "apps/cli/node_modules/limits/index.cjs": "exports.limit = 7;\n",
    "apps/cli/dist/cli-usage.js": 'export const cliUsage = "an older usage";\n',
  });

async function usageIn(root) {
  const result = await build({
    absWorkingDir: root,
    bundle: true,
    entryPoints: ["apps/cli/src/cli-usage.ts"],
    format: "esm",
    plugins: [await cliUsageTextPlugin(build, root)],
    write: false,
  });
  return result.outputFiles[0].text;
}

it("takes the usage from the sources, not from an older compiled output", async () => {
  const scratch = await folder({});
  vi.stubEnv("TMPDIR", scratch);
  const root = await repository(
    'import { runUsage } from "./run-command.js";\nexport const cliUsage = `Usage:\\n${runUsage}`;\n',
  );
  const text = await usageIn(root);
  expect(text).toContain("Usage:\\nlervo run 7");
  expect(text).not.toContain("readFileSync");
  expect((await readdir(scratch)).filter((name) => name.startsWith("lervo-cli-usage-"))).toEqual(
    [],
  );
});

it("refuses a usage module that gives no text", async () => {
  const root = await repository("export const cliUsage = '';\n");
  await expect(usageIn(root)).rejects.toThrow("apps/cli/src/cli-usage.ts exports no usage text.");
});
