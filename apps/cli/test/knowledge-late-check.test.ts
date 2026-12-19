import {
  lstat,
  lutimes,
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  checkClaimAt,
  providerCheckId,
  removeStaleCheckClaims,
} from "../src/knowledge-late-check.js";

const ID = "lervo-gate.AbCdEf0123";
const directory = () => mkdtemp(join(tmpdir(), "lervo-late-check-"));

describe("checkClaimAt", () => {
  it("gives the result to the gate that claims first and keeps its link for the hook", async () => {
    const root = await directory();
    const claim = checkClaimAt(join(root, ID))!;
    expect(claim.id).toBe(ID);
    await expect(claim.settle()).resolves.toBe("gate");
    expect(await readlink(join(root, ID))).toBe("gate");
  });

  it("gives the result to the hook that stopped waiting and removes its link", async () => {
    const root = await directory();
    await symlink("deadline", join(root, ID));
    await expect(checkClaimAt(join(root, ID))!.settle()).resolves.toBe("hook");
    expect(await readdir(root)).toEqual([]);
  });

  it("settles once, whatever the link becomes after", async () => {
    const root = await directory();
    const claim = checkClaimAt(join(root, ID))!;
    await expect(claim.settle()).resolves.toBe("gate");
    // The hook removes the gate's link; a second settle must not claim the check again.
    await rm(join(root, ID));
    await expect(claim.settle()).resolves.toBe("gate");
    expect(await readdir(root)).toEqual([]);
  });

  it("rejects a claim it cannot write instead of choosing an owner", async () => {
    const root = await directory();
    await expect(checkClaimAt(join(root, "missing", ID))!.settle()).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it.each([["has space"], ["x".repeat(65)], ["ünicode"], ["a:b"]])(
    "is null for a path whose name %j is not a check ID",
    (name) => {
      expect(checkClaimAt(join("/tmp", name))).toBeNull();
    },
  );

  it("accepts a name of 64 characters, the length of a provider check ID", () => {
    expect(checkClaimAt(join("/tmp", "a".repeat(64)))?.id).toBe("a".repeat(64));
  });
});

describe("removeStaleCheckClaims", () => {
  const now = new Date("2026-12-19T12:00:00Z");
  const age = async (path: string, minutes: number) => {
    const at = new Date(now.getTime() - minutes * 60_000);
    // lutimes sets the link's own time; utimes would follow it.
    await lutimes(path, at, at);
  };

  it("removes only check-ID links older than ten minutes and counts them", async () => {
    const root = await directory();
    await symlink("deadline", join(root, "lervo-gate.old0000000"));
    await age(join(root, "lervo-gate.old0000000"), 11);
    await symlink("deadline", join(root, "lervo-gate.young00000"));
    await age(join(root, "lervo-gate.young00000"), 9);
    await symlink("deadline", join(root, "not an id"));
    await age(join(root, "not an id"), 60);
    await writeFile(join(root, "lervo-gate.file000000"), "");
    await age(join(root, "lervo-gate.file000000"), 60);
    await mkdir(join(root, "lervo-gate.dir0000000"));

    await expect(removeStaleCheckClaims(root, now)).resolves.toBe(1);
    expect((await readdir(root)).sort()).toEqual([
      "lervo-gate.dir0000000",
      "lervo-gate.file000000",
      "lervo-gate.young00000",
      "not an id",
    ]);
  });

  it("finds nothing to remove in a directory no hook made yet", async () => {
    const root = await directory();
    await expect(removeStaleCheckClaims(join(root, "checks"), now)).resolves.toBe(0);
  });

  it("rejects a directory it cannot read", async () => {
    const root = await directory();
    await writeFile(join(root, "checks"), "");
    await expect(removeStaleCheckClaims(join(root, "checks"), now)).rejects.toMatchObject({
      code: "ENOTDIR",
    });
    expect((await lstat(join(root, "checks"))).isFile()).toBe(true);
  });
});

describe("providerCheckId", () => {
  it("is the same for the same session, occasion, and action, and a valid claim name", () => {
    const id = providerCheckId("session-1", "toolu_1", "commit");
    expect(id).toBe(providerCheckId("session-1", "toolu_1", "commit"));
    expect(id).toMatch(/^[0-9a-f]{64}$/u);
    expect(checkClaimAt(join("/tmp", id))?.id).toBe(id);
  });

  it("differs when any part differs, including parts that join to the same text", () => {
    const ids = new Set([
      providerCheckId("session-1", "toolu_1", "commit"),
      providerCheckId("session-2", "toolu_1", "commit"),
      providerCheckId("session-1", "toolu_2", "commit"),
      providerCheckId("session-1", "toolu_1", "push"),
      providerCheckId("session-1toolu_1", "", "commit"),
    ]);
    expect(ids.size).toBe(5);
  });
});
