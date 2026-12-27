import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { readFileUsers, testCode, usersOf } from "../lib/ci-script-users.mjs";

const roots = [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

async function repository(files) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-script-users-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), text);
  }
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  execFileSync("git", ["add", "-A"], { cwd: root });
  return root;
}

describe("the code that uses a CI script (ADR-1035)", () => {
  it("finds an import, a joined path, a command and a root file", async () => {
    const users = readFileUsers(
      await repository({
        "scripts/quality/lib/text.mjs": "export const text = 1; // text.mjs\n",
        "apps/cli/scripts/build.mjs":
          'import { text } from "../../../scripts/quality/lib/text.mjs";',
        "packages/a/test/a.test.ts": 'const file = join(root, "lib", "text.mjs");',
        "scripts/release/run.sh": "#!/bin/sh\nnode scripts/quality/lib/text.mjs --check\n",
        "vitest.config.ts": 'export default { setupFiles: ["./scripts/quality/lib/text.mjs"] };',
        "packages/b/src/b.ts":
          'import "./context.mjs"; import "./text.mjs.map"; import "./text.mts";',
        "docs/a.mjs": 'import "../scripts/quality/lib/text.mjs";',
        "scripts/quality/durations.json": '{"scripts/quality/lib/text.mjs": 1}',
      }),
    );
    expect([...usersOf("scripts/quality/lib/text.mjs", users)].sort()).toEqual([
      "apps/cli/scripts/build.mjs",
      "packages/a/test/a.test.ts",
      "scripts/release/run.sh",
      "vitest.config.ts",
    ]);
    expect(usersOf("scripts/quality/lib/unnamed.mjs", users)).toEqual([]);
  });

  it("does not count a comment line, and still counts code beside a comment", async () => {
    const users = readFileUsers(
      await repository({
        "scripts/quality/a.mjs": "// See text.mjs.\n/**\n * As text.mjs does.\n */\nexport {};\n",
        "scripts/quality/b.sh": "#!/bin/sh\n# text.mjs reads this\ntrue\n",
        "scripts/quality/c.mjs": 'import "./text.mjs"; // the text\n',
      }),
    );
    expect(usersOf("scripts/quality/text.mjs", users)).toEqual(["scripts/quality/c.mjs"]);
  });

  it("tells test code from the code it tests", () => {
    for (const path of ["apps/cli/test/a.test.ts", "scripts/quality/test/fixtures/a.mjs"])
      expect(testCode(path), path).toBe(true);
    for (const path of ["scripts/quality/lib/test-user-state.mjs", "apps/cli/src/testing.ts"])
      expect(testCode(path), path).toBe(false);
  });
});
