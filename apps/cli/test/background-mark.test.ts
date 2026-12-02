import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { BACKGROUND_MARK } from "../src/background-mark.js";
import {
  handOffDetachedLaunches,
  launchDetachedKnowledgeWorker,
  type DetachedLaunch,
} from "../src/detached-knowledge-worker.js";

const execute = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  handOffDetachedLaunches(null);
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("the mark of a program Lervo runs behind a session", () => {
  it("is on a program it starts, and on what that one starts", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-mark-"));
    roots.push(root);
    const written = resolve(root, "seen.json");
    const entry = resolve(root, "worker.mjs");
    await writeFile(
      entry,
      `import { execFileSync } from "node:child_process";
       import { writeFileSync } from "node:fs";
       const child = execFileSync(process.execPath, ["-p", "process.env.LERVO_BACKGROUND"]);
       writeFileSync(${JSON.stringify(written)}, JSON.stringify([process.env.LERVO_BACKGROUND, String(child).trim()]));`,
    );
    expect(await launchDetachedKnowledgeWorker({ root, entry, args: [] })).toBe(true);
    let seen: unknown = null;
    for (let attempt = 0; attempt < 200 && seen === null; attempt += 1) {
      seen = await readFile(written, "utf8").then(JSON.parse, () => null);
      if (seen === null) await new Promise((settle) => setTimeout(settle, 20));
    }
    expect(seen).toEqual(["1", "1"]);
  });

  it("goes with a program the hook's client starts instead", async () => {
    const launches: DetachedLaunch[] = [];
    handOffDetachedLaunches((launch) => launches.push(launch) > 0);
    await launchDetachedKnowledgeWorker({ root: "/", entry: "/worker.mjs", args: [] });
    expect(launches[0]?.env).toMatchObject(BACKGROUND_MARK);
  });

  it.runIf(process.platform === "darwin")("can be read from outside, as the app does", async () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10_000)"], {
      env: { ...process.env, ...BACKGROUND_MARK },
      stdio: "ignore",
    });
    try {
      const seen = async () =>
        (await execute("/bin/ps", ["-wwE", "-o", "command=", "-p", String(child.pid)])).stdout;
      let text = await seen();
      for (let attempt = 0; attempt < 50 && !text.includes("LERVO_BACKGROUND=1"); attempt += 1) {
        await new Promise((settle) => setTimeout(settle, 20));
        text = await seen();
      }
      expect(text).toContain("LERVO_BACKGROUND=1");
    } finally {
      child.kill();
    }
  });
});
