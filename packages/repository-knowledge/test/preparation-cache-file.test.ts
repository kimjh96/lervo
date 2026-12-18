import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, open, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { deserialize, serialize } from "node:v8";

import { afterEach, describe, expect, it } from "vitest";
import { sha256 } from "../src/integrity.js";
import {
  preparationCachePath,
  readPreparationCache,
  writePreparationCache,
} from "../src/preparation-cache-file.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function root() {
  const path = await mkdtemp(resolve(tmpdir(), "lervo-preparation-cache-"));
  roots.push(path);
  return path;
}

describe("preparation cache persistence", () => {
  it("roundtrips across owners, rejects changed or truncated payloads, and rebuilds after deletion", async () => {
    const path = await root();
    expect(await readPreparationCache(path, "source-units")).toBeNull();
    const value = { units: ["first", "한글"] };
    await writePreparationCache(path, "source-units", value);
    expect(await readPreparationCache(path, "source-units")).toEqual(value);
    const cachePath = resolve(path, preparationCachePath("source-units"));
    const bytes = await readFile(cachePath);
    bytes[bytes.length - 3] = 0x78;
    await writeFile(cachePath, bytes);
    expect(await readPreparationCache(path, "source-units")).toBeNull();
    await writeFile(cachePath, bytes.subarray(0, 80));
    expect(await readPreparationCache(path, "source-units")).toBeNull();
    await rm(resolve(path, ".lervo/state"), { recursive: true });
    await writePreparationCache(path, "source-units", value);
    expect(await readPreparationCache(path, "source-units")).toEqual(value);
  });

  it("does not follow a symbolic state directory or cache file", async () => {
    const path = await root();
    const outside = await root();
    await mkdir(resolve(path, ".lervo"));
    await symlink(outside, resolve(path, ".lervo/state"));
    await writePreparationCache(path, "source-units", { ignored: true });
    expect(await readdir(outside)).toEqual([]);
    expect(await readPreparationCache(path, "source-units")).toBeNull();
    await rm(resolve(path, ".lervo/state"));
    const cachePath = resolve(path, preparationCachePath("source-units"));
    await mkdir(dirname(cachePath), { recursive: true });
    await writeFile(resolve(outside, "target"), "original");
    await symlink(resolve(outside, "target"), cachePath);
    expect(await readPreparationCache(path, "source-units")).toBeNull();
    await writePreparationCache(path, "source-units", { replaced: true });
    expect(await readFile(resolve(outside, "target"), "utf8")).toBe("original");
  });

  it("rejects incompatible runtimes and oversized files, and tolerates an unavailable directory", async () => {
    const path = await root();
    const cachePath = resolve(path, preparationCachePath("ranker"));
    await mkdir(dirname(cachePath), { recursive: true });
    const payload = serialize({ schemaVersion: 2, runtime: "old-runtime", value: {} });
    await writeFile(cachePath, Buffer.concat([Buffer.from(`${sha256(payload)}\n`), payload]));
    expect(await readPreparationCache(path, "ranker")).toBeNull();
    const handle = await open(cachePath, "w");
    try {
      await handle.truncate(128 * 1024 * 1024 + 1);
    } finally {
      await handle.close();
    }
    expect(await readPreparationCache(path, "ranker")).toBeNull();
    await rm(resolve(path, ".lervo/state"), { recursive: true });
    await writeFile(resolve(path, ".lervo/state"), "unavailable");
    await expect(writePreparationCache(path, "ranker", {})).resolves.toEqual({
      cache: "ranker",
      code: "preparation_cache_directory_unsafe",
    });
    expect(await readPreparationCache(path, "ranker")).toBeNull();
  });

  it("rebuilds legacy JSON and invalid binary envelopes without changing Unicode or tuple values", async () => {
    const path = await root();
    const cachePath = resolve(path, preparationCachePath("source-units"));
    await mkdir(dirname(cachePath), { recursive: true });
    const oldPayload = JSON.stringify({
      schemaVersion: 1,
      runtime: `${process.versions.node}/${process.versions.unicode}/${process.versions.icu}`,
      value: { old: true },
    });
    await writeFile(cachePath, `${sha256(oldPayload)}\n${oldPayload}`);
    expect(await readPreparationCache(path, "source-units")).toBeNull();
    const value = {
      entries: [["한글 😀", [0, 42, null, String.fromCharCode(0xd800), "e\u0301"]]],
      frequencies: new Map([["한글", 2]]),
    };
    await writePreparationCache(path, "source-units", value);
    expect(await readPreparationCache(path, "source-units")).toEqual(value);
    const stored = await readFile(cachePath);
    const envelope = deserialize(stored.subarray(72));
    expect(envelope.schemaVersion).toBe(2);
    for (const payload of [
      serialize({ ...envelope, schemaVersion: 999 }),
      Buffer.from("invalid"),
    ]) {
      await writeFile(cachePath, Buffer.concat([Buffer.from(`${sha256(payload)}\n`), payload]));
      expect(await readPreparationCache(path, "source-units")).toBeNull();
    }
  });

  it("recovers interrupted temporary files and tolerates racing projection writers", async () => {
    const path = await root();
    const directory = dirname(resolve(path, preparationCachePath("source-units")));
    await mkdir(directory, { recursive: true });
    const abandoned = ".source-units-00000000-0000-0000-0000-000000000000.tmp";
    await writeFile(resolve(directory, abandoned), "incomplete");
    const values = Array.from({ length: 8 }, (_, index) => ({ index, payload: "x".repeat(4096) }));
    const results = await Promise.all(
      values.map((value) => writePreparationCache(path, "source-units", value)),
    );
    expect(results).toEqual(values.map(() => null));
    const loaded = await readPreparationCache(path, "source-units");
    if (loaded !== null) expect(values).toContainEqual(loaded);
    await writePreparationCache(path, "source-units", values[0]);
    expect(await readPreparationCache(path, "source-units")).toEqual(values[0]);
    expect(await readdir(directory)).toEqual(["source-units.cache"]);
  });

  it("keeps a temporary file whose writing process still runs and sweeps one whose process ended", async () => {
    const path = await root();
    const directory = dirname(resolve(path, preparationCachePath("file-reads")));
    await mkdir(directory, { recursive: true });
    const running = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"]);
    const ended = spawn(process.execPath, ["-e", ""]);
    await once(ended, "exit");
    try {
      const uuid = "00000000-0000-0000-0000-000000000000";
      const names = {
        ownProcess: `.file-reads-${process.pid}-${uuid}.tmp`,
        otherRunningProcess: `.file-reads-${running.pid}-${uuid}.tmp`,
        // Process 1 runs under another user, so signalling it is refused rather than unanswered.
        otherUsersProcess: `.file-reads-1-${uuid}.tmp`,
        endedProcess: `.file-reads-${ended.pid}-${uuid}.tmp`,
        withoutProcess: `.file-reads-${uuid}.tmp`,
        otherCache: `.ranker-${ended.pid}-${uuid}.tmp`,
      };
      for (const name of Object.values(names)) await writeFile(resolve(directory, name), "partial");

      expect(await writePreparationCache(path, "file-reads", { stored: true })).toBeNull();

      expect((await readdir(directory)).sort()).toEqual(
        [
          names.ownProcess,
          names.otherRunningProcess,
          names.otherUsersProcess,
          names.otherCache,
          "file-reads.cache",
        ].sort(),
      );
      expect(await readPreparationCache(path, "file-reads")).toEqual({ stored: true });
    } finally {
      running.kill();
    }
  });

  it("reports no failure when a write starts while another one is still writing", async () => {
    const path = await root();
    const directory = dirname(resolve(path, preparationCachePath("file-reads")));
    const value = new Uint8Array(32 * 1024 * 1024).fill(7);
    const first = writePreparationCache(path, "file-reads", value);
    let seen = false;
    for (let attempt = 0; attempt < 2_000 && !seen; attempt += 1) {
      const entries = await readdir(directory).catch(() => [] as string[]);
      seen = entries.some((entry) => entry.endsWith(".tmp"));
      if (!seen) await new Promise((settle) => setImmediate(settle));
    }
    const second = writePreparationCache(path, "file-reads", value);

    expect(await Promise.all([first, second])).toEqual([null, null]);
    const stored = await readPreparationCache(path, "file-reads");
    expect(stored instanceof Uint8Array && Buffer.compare(stored, value) === 0).toBe(true);
  });
});
