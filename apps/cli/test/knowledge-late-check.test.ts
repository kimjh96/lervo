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
import { existsSync } from "node:fs";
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
const ALLOWED = { outcome: "allowed" } as const;
const ignore = () => undefined;

describe("checkClaimAt", () => {
  it("gives the result to the gate that claims first, naming its decision for the hook", async () => {
    const root = await directory();
    const claim = checkClaimAt(join(root, ID), ignore)!;
    expect(claim.id).toBe(ID);
    expect(claim.published()).toBeNull();
    await expect(claim.settle(ALLOWED)).resolves.toBe("gate");
    expect(await readlink(join(root, ID))).toBe("allowed");
    expect(claim.published()).toBe("allowed");
  });

  it("shows a held decision's reason before the link names it", async () => {
    const root = await directory();
    const seen: string[] = [];
    const claim = checkClaimAt(join(root, ID), (reason) =>
      seen.push(`${reason} with link ${String(existsSync(join(root, ID)))}`),
    )!;
    await expect(claim.settle({ outcome: "held", reason: "Held: x" })).resolves.toBe("gate");
    expect(seen).toEqual(["Held: x with link false"]);
    expect(await readlink(join(root, ID))).toBe("held");
    expect(claim.published()).toBe("held");
  });

  it("shows a held decision's reason when the claim cannot be looked at, as the action is held", async () => {
    const root = await directory();
    await writeFile(join(root, "checks"), "a file where the directory belongs");
    const seen: string[] = [];
    const claim = checkClaimAt(join(root, "checks", ID), (reason) => seen.push(reason))!;
    await expect(claim.settle({ outcome: "held", reason: "Held: x" })).rejects.toThrow();
    expect(seen).toEqual(["Held: x"]);
  });

  it("shows no held reason once the hook stopped waiting, since the action ran", async () => {
    const root = await directory();
    await symlink("deadline", join(root, ID));
    const seen: string[] = [];
    const claim = checkClaimAt(join(root, ID), (reason) => seen.push(reason))!;
    await expect(claim.settle({ outcome: "held", reason: "Held: x" })).resolves.toBe("hook");
    expect(seen).toEqual([]);
  });

  it("gives the result to the hook that stopped waiting, removes its link, and publishes nothing", async () => {
    const root = await directory();
    await symlink("deadline", join(root, ID));
    const claim = checkClaimAt(join(root, ID), ignore)!;
    await expect(claim.settle(ALLOWED)).resolves.toBe("hook");
    expect(await readdir(root)).toEqual([]);
    expect(claim.published()).toBeNull();
  });

  it("settles once with its first decision, whatever the link becomes after", async () => {
    const root = await directory();
    const seen: string[] = [];
    const claim = checkClaimAt(join(root, ID), (reason) => seen.push(reason))!;
    await expect(claim.settle(ALLOWED)).resolves.toBe("gate");
    // The hook removes the gate's link; a second settle must not claim the check again.
    await rm(join(root, ID));
    await expect(claim.settle({ outcome: "held", reason: "Held: x" })).resolves.toBe("gate");
    expect(await readdir(root)).toEqual([]);
    expect(seen).toEqual([]);
    expect(claim.published()).toBe("allowed");
  });

  it("rejects a claim it cannot write instead of choosing an owner", async () => {
    const root = await directory();
    const claim = checkClaimAt(join(root, "missing", ID), ignore)!;
    await expect(claim.settle(ALLOWED)).rejects.toMatchObject({ code: "ENOENT" });
    expect(claim.published()).toBeNull();
  });

  it.each([["has space"], ["x".repeat(65)], ["ünicode"], ["a:b"]])(
    "is null for a path whose name %j is not a check ID",
    (name) => {
      expect(checkClaimAt(join("/tmp", name), ignore)).toBeNull();
    },
  );

  it("accepts a name of 64 characters, the length of a provider check ID", () => {
    expect(checkClaimAt(join("/tmp", "a".repeat(64)), ignore)?.id).toBe("a".repeat(64));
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
    expect(checkClaimAt(join("/tmp", id), ignore)?.id).toBe(id);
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
