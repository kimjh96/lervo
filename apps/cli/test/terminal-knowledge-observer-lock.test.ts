// The checkout's one knowledge observer slot (pli_7619f36d, pli_b85104f2).
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it } from "vitest";

import { withKnowledgeObserver } from "../src/terminal-knowledge-observer-lock.js";
import { knowledgeDeliveryStateDirectory } from "../src/terminal-knowledge-session.js";

const checkout = () => mkdtemp(resolve(tmpdir(), "lervo-observer-lock-"));
const stateDirectory = async (root: string) => (await knowledgeDeliveryStateDirectory(root, true))!;

/** The slot's lock file, found as the one file a first observer leaves in the state directory. */
async function slotLockPath(root: string): Promise<string> {
  const directory = await stateDirectory(root);
  const before = new Set(await readdir(directory));
  await withKnowledgeObserver(root, async () => null);
  const added = (await readdir(directory)).filter((name) => !before.has(name));
  expect(added).toHaveLength(1);
  return resolve(directory, added[0]!);
}

describe("the knowledge observer slot", () => {
  it("lets one observer hold the slot until it returns", async () => {
    const root = await checkout();
    const inner = await withKnowledgeObserver(root, async () => ({
      second: await withKnowledgeObserver(root, async () => "second ran"),
    }));
    expect(inner).toEqual({ second: null });
    expect(await withKnowledgeObserver(root, async () => "ran after")).toBe("ran after");
  });

  it("lets exactly one of two observers that start together hold the slot (pli_b85104f2)", async () => {
    const root = await checkout();
    for (let round = 0; round < 20; round += 1) {
      let inside = 0;
      let most = 0;
      const observe = async () => {
        inside += 1;
        most = Math.max(most, inside);
        await delay(5);
        inside -= 1;
        return "observed";
      };
      const results = await Promise.all([
        withKnowledgeObserver(root, observe),
        withKnowledgeObserver(root, observe),
      ]);
      expect(most).toBe(1);
      expect(results.filter((result) => result === "observed").length).toBeGreaterThanOrEqual(1);
    }
  });

  it("frees the slot when its holder process is killed, with nothing left to take over", async () => {
    const root = await checkout();
    const path = await slotLockPath(root);
    // Another process holds the slot's lock the way an observer does, until it is killed.
    const holder = spawn(
      process.execPath,
      [
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
         const database = new DatabaseSync(process.argv[1]);
         database.exec("BEGIN IMMEDIATE;");
         process.stdout.write("held\\n");
         setInterval(() => {}, 1000);`,
        path,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    await once(holder.stdout!, "data");
    expect(await withKnowledgeObserver(root, async () => "ran while held")).toBeNull();
    holder.kill("SIGKILL");
    await once(holder, "exit");
    expect(await withKnowledgeObserver(root, async () => "ran after the kill")).toBe(
      "ran after the kill",
    );
  });

  it.each([
    ["an empty observer.lock", ""],
    [
      "an observer.lock naming this live process",
      `${JSON.stringify({ processId: process.pid })}\n`,
    ],
  ])("is not held by %s an earlier version left (pli_7619f36d)", async (_left, text) => {
    const root = await checkout();
    await writeFile(resolve(await stateDirectory(root), "observer.lock"), text);
    expect(await withKnowledgeObserver(root, async () => "observed")).toBe("observed");
  });

  it("throws on a slot lock it cannot open, such as another user's, and never observes (pli_736a74df)", async () => {
    const root = await checkout();
    const path = await slotLockPath(root);
    await chmod(path, 0o000);
    let observed = false;
    try {
      await expect(
        withKnowledgeObserver(root, async () => {
          observed = true;
        }),
      ).rejects.toMatchObject({ code: "EACCES" });
      expect(observed).toBe(false);
    } finally {
      await chmod(path, 0o600);
    }
  });

  it("throws a lock contention met inside the observation instead of reading it as held", async () => {
    const root = await checkout();
    const busy = Object.assign(new Error("database is locked"), { errcode: 5 });
    await expect(
      withKnowledgeObserver(root, async () => {
        throw busy;
      }),
    ).rejects.toBe(busy);
  });
});
