import { rm } from "node:fs/promises";

import {
  everyUnlinkedDocument,
  readUnlinkedBacklog,
  refreshRepositoryLinkWeb,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect, it } from "vitest";

import { fixture } from "../../../packages/repository-knowledge-runtime/test/fixture.js";
import { residentHealthRefresh } from "../src/resident-health-refresh.js";
import type { RefreshProjections } from "../src/resident-projection-process.js";

const movedAt = new Date("2026-12-29T00:00:00.000Z");
const never = new AbortController().signal;
let checkout: Awaited<ReturnType<typeof fixture>>;
beforeEach(async () => {
  checkout = await fixture(true);
});
afterEach(async () => {
  await checkout.storage.close();
  await rm(checkout.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const refreshHealth = (refresh: RefreshProjections) => {
  const { root, storage } = checkout;
  return residentHealthRefresh({ root, storage, now: () => new Date(), refresh }).refreshHealth!;
};
/** What the last look at the unlinked documents left: the route it chose, and its failure. */
const look = async () => {
  const { backlog, unreadable } = await readUnlinkedBacklog(checkout.root);
  return { route: backlog.route, failure: backlog.failure, unreadable };
};
const none = { route: null, failure: null, unreadable: null };

it("looks at the unlinked documents once the refresh ended, by the web it wrote (ADR-1108)", async () => {
  let end = () => {};
  const asked: unknown[] = [];
  const refreshed = refreshHealth(async (root, at, signal) => {
    asked.push(root, at, signal);
    await new Promise<void>((resolve) => (end = resolve));
    const web = await refreshRepositoryLinkWeb(root, new Date());
    if ("failure" in web) throw new Error(web.failure);
  })(movedAt, never);
  // Time enough for a look that did not wait: with no web yet, it would leave a failure.
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(await look()).toEqual(none);
  expect(() => everyUnlinkedDocument(checkout.root)).toThrow();
  end();
  await refreshed;
  expect(asked).toEqual([checkout.root, movedAt, never]);
  expect(await look()).toEqual({ ...none, route: "turn_end" });
});

it("does not look after a refresh that failed, and passes its failure on", async () => {
  const failure = Object.assign(new Error("ended"), { code: "health_refresh_process_ended" });
  await expect(refreshHealth(() => Promise.reject(failure))(movedAt, never)).rejects.toBe(failure);
  expect(await look()).toEqual(none);
});

it("does not look when the resident stopped while the refresh ran", async () => {
  const stop = new AbortController();
  await refreshHealth(async (root) => {
    await refreshRepositoryLinkWeb(root, new Date());
    stop.abort();
  })(movedAt, stop.signal);
  expect(await look()).toEqual(none);
});

it("gives a host without a way to refresh nothing to call", () => {
  const { root, storage } = checkout;
  const now = () => new Date();
  expect(residentHealthRefresh({ root, storage, now, refresh: undefined })).toEqual({});
});
