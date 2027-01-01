import { execFileSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  rmSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { eventStoreChannelDirectory, listenEventStoreChanges } from "../src/change-channel.js";
import { pingWriters } from "../src/change-channel-ping-writers.js";
import { type EventDraftV1, SQLiteEventStore } from "../src/index.js";
import { localBootKey, localHostKey } from "../src/process-identity.js";

const projectId = "prj_01234567";
const digest = (letter: string): `sha256:${string}` => `sha256:${letter.repeat(64)}`;
let root: string;
let fifo: string;
let store: SQLiteEventStore;
let count = 0;
const closers: (() => void)[] = [];

function draft(): EventDraftV1 {
  count += 1;
  return {
    eventId: `evt_${String(count).padStart(8, "0")}`,
    projectId,
    runId: "run_01234567",
    sessionId: "ses_01234567",
    type: "run.completed",
    occurredAt: "2026-08-18T00:00:00Z",
    actor: { kind: "system" },
    schemaVersion: 1,
    policyVersion: digest("a"),
    payload: {
      resultDigest: digest("b"),
      artifactIds: [`art_${"b".repeat(64)}`],
      verificationStatus: "not_run",
    },
  };
}

/** A reader of `fifo`, and how many pings wait in it. */
function reader() {
  const descriptor = openSync(fifo, constants.O_RDWR | constants.O_NONBLOCK);
  let open = true;
  const close = () => {
    if (open) closeSync(descriptor);
    open = false;
  };
  closers.push(close);
  return {
    close,
    pings: () => {
      try {
        return readSync(descriptor, Buffer.alloc(65_536));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EAGAIN") return 0;
        throw error;
      }
    },
  };
}
const makeFifo = () => execFileSync("mkfifo", ["-m", "600", fifo]);

describe.skipIf(process.platform === "win32")("the writing ends a store keeps (ADR-1212)", () => {
  beforeEach(async () => {
    root = await mkdtemp(resolve(tmpdir(), "lervo-ping-writers-"));
    const path = resolve(root, ".lervo/data/events.sqlite");
    store = await SQLiteEventStore.open({ path, projectId });
    // A real subscriber creates the run directory.
    const listener = listenEventStoreChanges(
      path,
      () => undefined,
      () => undefined,
    );
    closers.push(() => listener.close());
    fifo = resolve(
      eventStoreChannelDirectory(path),
      `${localHostKey()}-${localBootKey()}-1-c0.fifo`,
    );
    makeFifo();
  });
  afterEach(async () => {
    store.close();
    for (const close of closers.splice(0)) close();
    await rm(root, { recursive: true, force: true });
  });

  it("pings through the end it opened first, one ping a commit", () => {
    const subscriber = reader();
    store.append(draft());
    expect(subscriber.pings()).toBe(1);
    // An end opened again would be refused now; the kept one is not.
    chmodSync(fifo, 0o000);
    store.append(draft());
    expect(subscriber.pings()).toBe(1);
  });

  it("reaches a subscriber that put another FIFO in the place of its first", () => {
    const first = reader();
    store.append(draft());
    first.close();
    rmSync(fifo);
    makeFifo();
    const second = reader();
    store.append(draft());
    expect(second.pings()).toBe(1);
  });

  it("removes the FIFO of a subscriber that went while its end was kept", () => {
    const subscriber = reader();
    store.append(draft());
    subscriber.close();
    store.append(draft());
    expect(existsSync(fifo)).toBe(false);
    expect(store.list()).toHaveLength(2);
  });

  it("lets go of the ends of FIFOs that are gone, and of all when it closes", () => {
    reader();
    const writers = pingWriters();
    const descriptor = writers.take(fifo, lstatSync(fifo));
    expect(writers.take(fifo, lstatSync(fifo))).toBe(descriptor);
    writers.keepOnly(new Set([fifo]));
    expect(fstatSync(descriptor).isFIFO()).toBe(true);
    writers.keepOnly(new Set());
    expect(() => fstatSync(descriptor)).toThrow("EBADF");
    const again = writers.take(fifo, lstatSync(fifo));
    writers.close();
    expect(() => fstatSync(again)).toThrow("EBADF");
  });

  it("lets go of a kept end at the next commit once its FIFO is gone", () => {
    const subscriber = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
    closers.push(() => closeSync(subscriber));
    store.append(draft());
    const buffer = Buffer.alloc(8);
    expect(readSync(subscriber, buffer)).toBe(1);
    rmSync(fifo);
    store.append(draft());
    // No writer stands any more.
    expect(readSync(subscriber, buffer)).toBe(0);
  });

  it("closes the store's kept ends with the store", () => {
    const subscriber = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
    closers.push(() => closeSync(subscriber));
    store.append(draft());
    const buffer = Buffer.alloc(8);
    expect(readSync(subscriber, buffer)).toBe(1);
    // While a writer stands, an empty FIFO says "later"; without one, it says "end".
    expect(() => readSync(subscriber, buffer)).toThrow("EAGAIN");
    store.close();
    expect(readSync(subscriber, buffer)).toBe(0);
  });
});
