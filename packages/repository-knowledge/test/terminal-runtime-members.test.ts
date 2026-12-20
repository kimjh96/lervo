import { chmod, lstat, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  inspectHostTerminalRuntime,
  materializeHostTerminalRuntime,
  RepositoryKnowledgeError,
  terminalRuntimeMembersBanner,
} from "../src/index.js";
import {
  terminalRuntimeMembersDigest,
  terminalRuntimeMembersMatch,
} from "../src/terminal-runtime-members.js";
import { readTerminalRuntimePointer } from "../src/terminal-runtime-store-paths.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const member = (path: string, text: string) => ({ path, content: Buffer.from(text) });
const members = [member("validator-a.cjs", "module.exports=1"), member("validator-b.cjs", "2")];
const declaring = (declared: typeof members) =>
  `#!/usr/bin/env node\n// Host native inventory: ${"0".repeat(64)}\n${terminalRuntimeMembersBanner(declared)}\nprocess.exit(0);\n`;

it("binds every member's name and bytes into one digest, whatever their order", () => {
  expect(terminalRuntimeMembersDigest([...members].reverse())).toBe(
    terminalRuntimeMembersDigest(members),
  );
  expect(terminalRuntimeMembersDigest([members[0]!, member("validator-b.cjs", "3")])).not.toBe(
    terminalRuntimeMembersDigest(members),
  );
  expect(terminalRuntimeMembersDigest([members[0]!, member("validator-c.cjs", "2")])).not.toBe(
    terminalRuntimeMembersDigest(members),
  );
});

it.each([
  ["a repeated name", [members[0]!, members[0]!]],
  ["a runtime entry's name", [member("native", "1")]],
  ["a path outside the directory", [member("../validator-a.cjs", "1")]],
  ["an empty member", [member("validator-a.cjs", "")]],
])("refuses %s with knowledge_source_unsafe", (_, invalid) => {
  expect(() => terminalRuntimeMembersDigest(invalid)).toThrow(
    expect.objectContaining({ code: "knowledge_source_unsafe" }) as RepositoryKnowledgeError,
  );
  expect(terminalRuntimeMembersMatch(declaring(members), invalid)).toBe(false);
});

it("matches exactly the members a runtime declares, and none for a runtime that declares none", () => {
  const plain = "#!/usr/bin/env node\nprocess.exit(0);\n";
  expect(terminalRuntimeMembersMatch(plain, [])).toBe(true);
  expect(terminalRuntimeMembersMatch(plain, members)).toBe(false);
  expect(terminalRuntimeMembersMatch(declaring(members), members)).toBe(true);
  expect(terminalRuntimeMembersMatch(declaring(members), [members[0]!])).toBe(false);
  expect(
    terminalRuntimeMembersMatch(declaring(members), [...members, member("validator-c.cjs", "3")]),
  ).toBe(false);
  expect(
    terminalRuntimeMembersMatch(declaring(members), [members[0]!, member("validator-b.cjs", "3")]),
  ).toBe(false);
});

async function published() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-runtime-members-"));
  roots.push(root);
  await materializeHostTerminalRuntime({
    store: root,
    runtimeContent: declaring(members),
    assets: [],
    members,
  });
  const directory = resolve(root, (await readTerminalRuntimePointer(root))!.directory);
  return { root, directory };
}

it("publishes the declared members privately beside the runtime", async () => {
  const { root, directory } = await published();
  expect(await inspectHostTerminalRuntime(root)).toBe("current");
  for (const { path } of members) {
    const stat = await lstat(resolve(directory, path));
    expect(stat.isFile()).toBe(true);
    if (process.platform !== "win32") expect(stat.mode & 0o777).toBe(0o600);
  }
});

const damages: ReadonlyArray<readonly [string, (directory: string) => Promise<void>]> = [
  [
    "a changed member",
    (directory: string) => writeFile(resolve(directory, "validator-b.cjs"), "3"),
  ],
  ["a missing member", (directory: string) => unlink(resolve(directory, "validator-b.cjs"))],
  [
    "an extra file",
    (directory: string) => writeFile(resolve(directory, "validator-c.cjs"), "3", { mode: 0o600 }),
  ],
  // The trust check, apart from the bytes: a file others may write is no longer the one published.
  ...(process.platform === "win32"
    ? []
    : ([
        [
          "a member others may write",
          (directory: string) => chmod(resolve(directory, "validator-b.cjs"), 0o666),
        ],
        [
          "a runtime others may write",
          (directory: string) => chmod(resolve(directory, "runtime-v2.mjs"), 0o664),
        ],
      ] as const)),
];

it.each(damages)(
  "treats a runtime with %s as unavailable and republishes it",
  async (_, damage) => {
    const { root, directory } = await published();
    await damage(directory);
    expect(await inspectHostTerminalRuntime(root)).toBe("unavailable");
    await materializeHostTerminalRuntime({
      store: root,
      runtimeContent: declaring(members),
      assets: [],
      members,
    });
    expect(await inspectHostTerminalRuntime(root)).toBe("current");
    expect((await readTerminalRuntimePointer(root))!.directory).toMatch(/-repair-[a-f0-9]{16}$/u);
  },
);

it("refuses to publish members the runtime does not declare", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-runtime-members-"));
  roots.push(root);
  await expect(
    materializeHostTerminalRuntime({
      store: root,
      runtimeContent: declaring(members),
      assets: [],
      members: [members[0]!],
    }),
  ).rejects.toThrow("Invalid host terminal runtime.");
  await expect(
    materializeHostTerminalRuntime({
      store: root,
      runtimeContent: "#!/usr/bin/env node\nprocess.exit(0);\n",
      assets: [],
      members,
    }),
  ).rejects.toThrow("Invalid host terminal runtime.");
  expect(await readTerminalRuntimePointer(root)).toBeNull();
});
