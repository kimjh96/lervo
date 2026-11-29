import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { compareNodeRootMoveStores } from "../src/node-repository-root-move-stores.js";
import {
  appendRecords,
  copyLervoDirectory,
  initializeCheckout,
  snapshotTree,
} from "./node-root-move-store-fixture.js";

const projectId = "prj_argo12345678";
let parent: string;
let previous: string;
let next: string;
const compare = (id = projectId) =>
  compareNodeRootMoveStores({ fromRoot: previous, toRoot: next, projectId: id });

beforeEach(async () => {
  parent = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-root-move-stores-")));
  previous = resolve(parent, "orca/argo");
  next = resolve(parent, "Lervo/argo");
  await mkdir(previous, { recursive: true });
  await mkdir(next, { recursive: true });
});
afterEach(async () => {
  await rm(parent, { recursive: true, force: true });
});

describe("event stores of a Node checkout move (ADR-0672)", () => {
  it("contains a checkout that holds no store or no record yet", async () => {
    expect(await compare()).toBe("contained");
    await initializeCheckout(previous, projectId);
    expect(await compare()).toBe("contained");
  });

  it("refuses a new checkout without a store, or with a store of its own", async () => {
    await initializeCheckout(previous, projectId);
    await appendRecords(previous, "registered", 3);
    expect(await compare()).toBe("diverged");
    // The argo case: the new checkout started its own short chain beside the registered one.
    await initializeCheckout(next, projectId);
    await appendRecords(next, "checkout", 1);
    expect(await compare()).toBe("diverged");
  });

  it("contains a carried store and refuses it once the registered checkout writes again", async () => {
    await initializeCheckout(previous, projectId);
    await appendRecords(previous, "registered", 3);
    await copyLervoDirectory(previous, next);
    expect(await compare()).toBe("contained");
    await appendRecords(next, "after_carry", 2);
    expect(await compare()).toBe("contained");
    await appendRecords(previous, "left_behind", 1);
    expect(await compare()).toBe("diverged");
  });

  it("cannot compare stores of another project and changes neither checkout", async () => {
    await initializeCheckout(previous, projectId);
    await appendRecords(previous, "registered", 2);
    await copyLervoDirectory(previous, next);
    const before = [await snapshotTree(previous), await snapshotTree(next)];
    expect(await compare("prj_other1234567")).toBe("unreadable");
    expect(await compare()).toBe("contained");
    expect([await snapshotTree(previous), await snapshotTree(next)]).toEqual(before);
  });
});
