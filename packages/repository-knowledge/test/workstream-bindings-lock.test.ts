import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  WORKSTREAM_BINDINGS_LOCK_PATH,
  withWorkstreamBindingsLock,
  WorkstreamBindingsBusyError,
} from "../src/index.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-bindings-lock-"));
  roots.push(root);
  return root;
}

describe("the workstream bindings lock", () => {
  it("runs one holder at a time, in an owner-only lock file", async () => {
    const root = await repository();
    const order: string[] = [];
    await Promise.all(
      ["first", "second", "third"].map((name) =>
        withWorkstreamBindingsLock(root, async () => {
          order.push(`${name}:in`);
          await new Promise((resolve_) => setTimeout(resolve_, 20));
          order.push(`${name}:out`);
        }),
      ),
    );

    for (let index = 0; index < order.length; index += 2)
      expect(order[index + 1]).toBe(order[index]!.replace(":in", ":out"));
    expect((await stat(resolve(root, WORKSTREAM_BINDINGS_LOCK_PATH))).mode & 0o777).toBe(0o600);
  });

  it("throws a busy error when another holder keeps it for the whole wait", async () => {
    const root = await repository();
    let release!: () => void;
    let acquired!: () => void;
    const locked = new Promise<void>((resolve_) => (acquired = resolve_));
    const holder = withWorkstreamBindingsLock(root, async () => {
      acquired();
      await new Promise<void>((resolve_) => (release = resolve_));
    });
    await locked;

    const waiting = withWorkstreamBindingsLock(root, async () => "ran", { waitMs: 50 });
    await expect(waiting).rejects.toBeInstanceOf(WorkstreamBindingsBusyError);
    await expect(waiting).rejects.toMatchObject({ code: "workstream_bindings_busy" });

    release();
    await holder;
    await expect(withWorkstreamBindingsLock(root, async () => "ran")).resolves.toBe("ran");
  });
});
