import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { confinedTo } from "../lib/confined-process.mjs";
import { openTrialChild } from "../lib/parts-trial.mjs";

let place;
let folder;
let outside;
beforeEach(async () => {
  place = await realpath(await mkdtemp(join(tmpdir(), "lervo-kept-")));
  [folder, outside] = [join(place, "t"), join(place, "outside")];
  await mkdir(folder);
});
afterEach(() => rm(place, { recursive: true, force: true }));

describe("where the system does not hold a program", () => {
  const refused = (sandbox) =>
    expect(confinedTo({ folder, outside, sandbox })).rejects.toThrow(
      /^untried_parts_not_confined: .*nothing was tried/u,
    );

  it("refuses without the program that confines", () => refused(join(place, "none")));

  it("refuses when that program lets a write out, or starts nothing", async () => {
    const stand = join(place, "stand-in");
    for (const body of ['shift 4; exec "$@"', "exit 71"]) {
      await writeFile(stand, `#!/bin/sh\n${body}\n`);
      await chmod(stand, 0o755);
      await refused(stand);
    }
  });
});

// Only macOS has the program; elsewhere the refusals above are what a caller meets.
describe.runIf(process.platform === "darwin")("a confined program", () => {
  let launch;
  beforeEach(async () => {
    launch = await confinedTo({ folder, outside });
  });
  const run = (file, ...args) => {
    const started = launch(file, args);
    return promisify(execFile)(started.file, started.args, { env: started.env });
  };
  const node = (code) => run(process.execPath, "--eval", code);

  it("writes in its folder, which it cannot take away, and nowhere else", async () => {
    await writeFile(outside, "mine");
    await run("/bin/sh", "-c", 'echo a > "$TMPDIR/a"; echo b > "$HOME/b"');
    expect(await readFile(join(folder, "a"), "utf8")).toBe("a\n");
    expect(await readFile(join(folder, "home/b"), "utf8")).toBe("b\n");
    for (const act of ['echo x > "$0"', 'rm "$0"', 'mv "$0" "$TMPDIR/taken"', 'chmod 000 "$0"'])
      await expect(run("/bin/sh", "-c", act, outside)).rejects.toThrow("not permitted");
    expect(await readFile(outside, "utf8")).toBe("mine");
    await expect(run("/bin/rm", "-rf", folder)).rejects.toThrow("not permitted");
    expect(existsSync(folder)).toBe(true);
  });

  it("ends what it started, and no other program", async () => {
    const stranger = spawn("/bin/sleep", ["60"]);
    try {
      await expect(run("/bin/kill", String(stranger.pid))).rejects.toThrow("not permitted");
      expect(stranger.signalCode).toBeNull();
      await run("/bin/sh", "-c", 'sleep 60 & kill "$!"');
    } finally {
      stranger.kill();
    }
  });

  it("connects to this computer and to sockets in its folder, and to no other socket", async () => {
    const connect = (listen, to) =>
      node(
        `const net = require("node:net");
         const server = net.createServer((socket) => socket.end()).listen(${listen}, () => {
           const socket = net.connect(${to});
           socket.on("connect", () => process.exit(0));
           socket.on("error", (error) => { console.error(error.code); process.exit(1); });
         });`,
      );
    await connect('0, "127.0.0.1"', "server.address().port, '127.0.0.1'");
    const socket = JSON.stringify(join(folder, "s"));
    await connect(socket, socket);
    // A socket of the system's own, which every program may otherwise connect to.
    await expect(connect('0, "127.0.0.1"', '"/private/var/run/mDNSResponder"')).rejects.toThrow(
      "EPERM",
    );
  });

  it("has no other program's service act for it", async () => {
    const name = `lervo.confined.${process.pid}`;
    await run("/usr/bin/defaults", "write", name, "a", "b").catch(() => undefined);
    await expect(promisify(execFile)("/usr/bin/defaults", ["read", name])).rejects.toThrow(
      "does not exist",
    );
  });

  it("still learns the user's name and folders", async () => {
    const { stdout } = await node('process.stdout.write(require("node:os").userInfo().username)');
    expect(stdout).toBe(userInfo().username);
    const asked = ["/usr/bin/getconf", "DARWIN_USER_TEMP_DIR"];
    const unconfined = await promisify(execFile)(asked[0], asked.slice(1));
    expect(await run(...asked)).toEqual(unconfined);
  });

  it("holds a kept Vitest that tries a part, and the tests it starts", async () => {
    const root = join(place, "checkout");
    await mkdir(root);
    const modules = join(import.meta.dirname, "../../../node_modules");
    await promisify(execFile)("/bin/ln", ["-s", modules, join(root, "node_modules")]);
    await writeFile(
      join(root, "vitest.config.ts"),
      'export default { test: { include: ["*.test.mjs"] } };\n',
    );
    await writeFile(join(root, "a.mjs"), "export const a = 1;\n");
    await writeFile(
      join(root, "a.test.mjs"),
      [
        'import { writeFileSync } from "node:fs";',
        'import { expect, it } from "vitest";',
        'import { a } from "./a.mjs";',
        'it("a", () => {',
        `  expect(() => writeFileSync(${JSON.stringify(outside)}, "")).toThrow("EPERM");`,
        "  expect(a).toBe(1);",
        "});",
      ].join("\n"),
    );
    const child = openTrialChild(root, launch);
    try {
      await child.ready();
      const [from, other] = ["export const a = 1;\n", "export const a = 2;\n"];
      const ask = (to) => child.ask({ file: "a.mjs", test: "a.test.mjs", from, to }, 20_000);
      expect(await ask(from)).toMatchObject({ runs: true, passed: true, loaded: true });
      expect(await ask(other)).toMatchObject({ passed: false, loaded: true });
      expect(
        await child.ask({ file: "a.mjs", test: "a.test.mjs", from: other, to: other }, 20_000),
      ).toEqual({ failure: "a.mjs is not the text its parts were read from" });
    } finally {
      child.close();
    }
  });
});
