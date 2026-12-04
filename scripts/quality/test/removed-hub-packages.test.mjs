import assert from "node:assert/strict";

import { describe, it } from "vitest";

import {
  needsRemovedHubPackageContent,
  removedHubDirectories,
  removedHubPackages,
  removedHubPackageViolations,
} from "../lib/removed-hub-packages.mjs";

// Built from parts, so this file never holds a forbidden reference itself.
const removed = (name) => `@lervo/${name}`;

const cleanFiles = [
  { path: "package.json", content: '{ "name": "lervo", "dependencies": { "@lervo/core": "1" } }' },
  {
    path: "apps/node-runtime/src/bin.ts",
    content: 'import { run } from "@lervo/node-runtime";\nconst hub = "@lervo/hub-like";\n',
  },
  { path: "tsconfig.json", content: '{ "paths": { "@lervo/core": ["packages/core/src"] } }' },
  { path: "vitest.config.ts", content: 'export default { alias: { "@lervo/core": "x" } };\n' },
  { path: "apps/hubris/src/index.ts", content: "export {};\n" },
];

function violationsWith(file) {
  return removedHubPackageViolations([...cleanFiles, file]);
}

describe("removed Hub package check", () => {
  it("lists the sixteen removed packages and their directories", () => {
    assert.equal(removedHubPackages.length, 16);
    assert.equal(new Set(removedHubPackages).size, 16);
    assert.ok(removedHubDirectories.includes("apps/hub/"));
    assert.ok(removedHubDirectories.includes("apps/hub-runtime/"));
    assert.ok(removedHubDirectories.includes("packages/policy-contract/"));
  });

  it("passes a repository without removed packages", () => {
    assert.deepEqual(removedHubPackageViolations(cleanFiles), []);
  });

  it("fails when a package.json names a removed package", () => {
    assert.deepEqual(
      violationsWith({
        path: "apps/cli/package.json",
        content: `{ "dependencies": { "${removed("hub-sync")}": "workspace:*" } }`,
      }),
      ["apps/cli/package.json names the removed package @lervo/hub-sync"],
    );
  });

  it("fails when a source, test or script file imports a removed package", () => {
    for (const [path, content, name] of [
      ["apps/cli/src/a.ts", `import { x } from "${removed("hub")}";\n`, "hub"],
      ["apps/cli/test/b.test.ts", `await import('${removed("policy")}/store');\n`, "policy"],
      ["scripts/c.mjs", `export { y } from "${removed("remote-command")}";\n`, "remote-command"],
      ["apps/ade/src/d.tsx", `vi.mock("${removed("hub-trace")}");\n`, "hub-trace"],
      ["scripts/e.js", `const z = require("${removed("managed-provider-host")}");\n`, null],
    ]) {
      assert.deepEqual(violationsWith({ path, content }), [
        `${path} imports the removed package @lervo/${name ?? "managed-provider-host"}`,
      ]);
    }
  });

  it("fails when tsconfig.json or vitest.config.ts has an alias for a removed package", () => {
    assert.deepEqual(
      violationsWith({
        path: "tsconfig.json",
        content: `{ "paths": { "${removed("hub-runtime")}": ["apps/hub-runtime/src"] } }`,
      }),
      ["tsconfig.json has an alias for the removed package @lervo/hub-runtime"],
    );
    assert.deepEqual(
      violationsWith({
        path: "vitest.config.ts",
        content: `export default { alias: [{ find: /^@lervo\\/${"policy-sqlite"}$/u }] };\n`,
      }),
      ["vitest.config.ts has an alias for the removed package @lervo/policy-sqlite"],
    );
  });

  it("fails when a removed directory has files again", () => {
    assert.deepEqual(violationsWith({ path: "packages/hub-command/src/index.ts" }), [
      "packages/hub-command/src/index.ts is in the removed directory packages/hub-command",
    ]);
  });

  it("skips documents, release intents and generated release metadata", () => {
    const history = `"${removed("hub-runtime")}"`;
    assert.deepEqual(
      removedHubPackageViolations([
        { path: "docs/decisions/x.md", content: history },
        { path: "docs/examples/old.package.json", content: history },
        { path: ".changes/x.json", content: history },
        { path: "apps/cli/release-artifact-manifest.json", content: history },
        { path: "apps/cli/release-sbom.cdx.json", content: history },
      ]),
      [],
    );
    assert.equal(needsRemovedHubPackageContent("docs/x/package.json"), false);
    assert.equal(needsRemovedHubPackageContent("apps/cli/src/a.ts"), true);
    assert.equal(needsRemovedHubPackageContent("README.md"), false);
  });
});
