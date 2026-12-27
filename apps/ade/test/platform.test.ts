import { describe, expect, it, vi } from "vitest";

import { oldestGiveUp } from "../src/features/draft-images";
import { localDrafts, localLists } from "../src/platform/storage";
import { bindVisibility, onceHiddenFor, whileSeen } from "../src/platform/visibility";
import { storageCutAtEachPlace } from "./stored-drafts";

/** An in-memory `Storage`. */
function memory(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, value),
  };
}

const noImages = () => Promise.reject(new Error("no images here"));

function drafts(storage = memory()) {
  const timers: (() => void)[] = [];
  let clock = 0;
  const target = new EventTarget();
  const store = localDrafts(noImages, storage, {
    now: () => (clock += 1),
    schedule: (run) => {
      timers.push(run);
      return timers.length as unknown as ReturnType<typeof setTimeout>;
    },
    cancel: () => undefined,
    page: target as unknown as Window,
  });
  return { store, storage, target, pause: () => timers.splice(0).forEach((run) => run()) };
}

describe("drafts in local storage", () => {
  it("stores a draft once typing pauses and reads unsaved text meanwhile", () => {
    const { store, storage, pause } = drafts();
    store.write("reply:wks_1", "Hel");
    store.write("reply:wks_1", "Hello");
    expect(storage.length).toBe(0);
    expect(store.read("reply:wks_1")).toBe("Hello");
    pause();
    expect(storage.length).toBe(1);
    store.write("reply:wks_1", "");
    pause();
    expect(storage.length).toBe(0);
    expect(store.read("reply:wks_1")).toBe("");
  });

  it("stores at once when asked, for words that leave the card before typing pauses", () => {
    const { store, storage } = drafts();
    store.write("reply:wks_1", "Hello");
    store.save();
    expect(drafts(storage).store.read("reply:wks_1")).toBe("Hello");
  });

  it("stores unsaved drafts when the page hides, and survives a reload", () => {
    const first = drafts();
    first.store.write("start", "Fix the login page");
    first.target.dispatchEvent(new Event("pagehide"));
    expect(drafts(first.storage).store.read("start")).toBe("Fix the login page");
  });

  it("keeps every draft whole, however many and however long they are", () => {
    const { store, storage, pause } = drafts();
    const words = (index: number) => `draft ${index}`;
    const all = Array.from({ length: 200 }, (_, index) => index);
    for (const index of all) {
      store.write(`reply:wks_${index}`, words(index));
      pause();
    }
    const long = "x".repeat(300_000);
    store.write("long", long);
    pause();
    const next = drafts(storage).store;
    expect(all.map((index) => next.read(`reply:wks_${index}`))).toEqual(all.map(words));
    expect(next.read("long")).toBe(long);
  });

  it("stores what is new before it forgets anything, whatever order they were written in", () => {
    const { drafts: store, cuts } = storageCutAtEachPlace();
    store.write("card", "Hello");
    store.save();
    store.write("card", "");
    store.write("sending", "Hello");
    expect(store.save()).toBe(true);
    expect(cuts.map(({ words }) => [...words.keys()])).toEqual([
      ["lervo.draft.card"],
      ["lervo.draft.card", "lervo.draft.sending"],
      ["lervo.draft.sending"],
    ]);
  });
});

describe("drafts in a storage that is full", () => {
  const LONG = "x".repeat(300);
  /** A storage of `room` characters that holds `LONG` for the card, and what a restart reads. */
  const full = (room: number) => {
    const { drafts: store, cuts } = storageCutAtEachPlace(undefined, room);
    store.write("card", LONG);
    expect(store.save()).toBe(true);
    const stored = (key: string) => storageCutAtEachPlace(cuts.at(-1)).drafts.read(key);
    return { store, stored };
  };

  it("take new words in the room of what the same save forgets", () => {
    const { store, stored } = full(400);
    store.write("sending", LONG);
    store.write("card", "");
    expect(store.save()).toBe(true);
    expect([stored("card"), stored("sending")]).toEqual(["", LONG]);
  });

  it("forget nothing while there is no room, and take it all once there is", () => {
    const { store, stored } = full(400);
    store.write("sending", `${LONG}${LONG}`);
    store.write("card", "");
    expect(store.save()).toBe(false);
    expect([stored("card"), stored("sending")]).toEqual([LONG, ""]);
    // The app itself goes on with what was written.
    expect([store.read("card"), store.read("sending")]).toEqual(["", `${LONG}${LONG}`]);
    // New words under one of the keys bring the rest of that save along.
    store.write("sending", `${LONG}${LONG}!`);
    expect(store.save()).toBe(false);
    expect(stored("card")).toBe(LONG);
    store.write("sending", "Sent");
    expect(store.save()).toBe(true);
    expect([stored("card"), stored("sending")]).toEqual(["", "Sent"]);
  });

  it("still forget what another save asks, when one was refused", () => {
    const { store, stored } = full(400);
    store.write("other", `${LONG}${LONG}`);
    expect(store.save()).toBe(false);
    store.write("card", "");
    expect(store.save()).toBe(true);
    expect([stored("card"), store.read("other")]).toEqual(["", `${LONG}${LONG}`]);
  });

  it("name the words that are not stored, until they are", () => {
    const { store, stored } = full(400);
    const changed = vi.fn();
    const stop = store.watch(changed);
    const unkept = () => ["card", "other"].filter(store.unkept);
    store.write("other", LONG);
    expect(unkept()).toEqual([]);
    store.save();
    expect(unkept()).toEqual(["other"]);
    expect(changed).toHaveBeenCalledTimes(1);
    // Typing on does not take the word back before a save has stored it.
    store.write("other", `${LONG}!`);
    expect(unkept()).toEqual(["other"]);
    // Another draft that goes makes room in the same save.
    store.write("card", "");
    store.save();
    expect(unkept()).toEqual([]);
    expect(stored("other")).toBe(`${LONG}!`);
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
    store.write("other", `${LONG}${LONG}`);
    store.save();
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("take what was refused in the room a later save makes, and never name what only leaves", () => {
    const { store, stored } = full(400);
    store.write("other", LONG);
    store.save();
    store.write("card", "");
    store.save();
    expect([store.unkept("other"), stored("other")]).toEqual([false, LONG]);
    store.write("sending", `${LONG}${LONG}`);
    store.write("other", "");
    store.save();
    expect([store.unkept("other"), store.unkept("sending")]).toEqual([false, true]);
  });
});

describe("draft images", () => {
  const image = { mediaType: "image/png", data: "AAAA", width: 1, height: 1 } as const;

  it("are unread, not none, when their part does not load, and load with the next call", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let loads = 0;
    const store = localDrafts(
      async () => {
        loads += 1;
        if (loads === 1) throw new Error("gone");
        return { read: async () => [image], write: async () => undefined };
      },
      memory(),
      { page: null },
    );
    expect(await store.readImages("reply:1")).toBeNull();
    expect(warned).toHaveBeenCalledExactlyOnceWith("draft_images_unreadable", expect.any(Error));
    warned.mockRestore();
    expect(await store.readImages("reply:1")).toEqual([image]);
    expect(await store.readImages("reply:1")).toEqual([image]);
    expect(loads).toBe(2);
  });

  it("answer whether they are kept, and log why they are not", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const full = new Error("full");
    let refuse = false;
    const store = localDrafts(
      async () => ({
        read: async () => [],
        write: async () => {
          if (refuse) throw full;
        },
      }),
      memory(),
      { page: null },
    );
    expect(await store.writeImages("reply:1", [image])).toBe(true);
    refuse = true;
    expect(await store.writeImages("reply:1", [image])).toBe(false);
    expect(warned.mock.calls).toEqual([["draft_images_unkept", full]]);
    warned.mockRestore();
  });

  it("give up those written longest ago until the rest fit, never the ones just written", () => {
    const kept = (...sizes: [key: string, writtenAt: number, characters: number][]) =>
      sizes.map(([key, writtenAt, characters]) => ({ key, writtenAt, characters }));
    const givesUp = oldestGiveUp(100);
    expect(givesUp(kept(["a", 1, 40], ["b", 2, 60]), "b")).toEqual([]);
    expect(givesUp(kept(["b", 2, 40], ["a", 1, 40], ["c", 3, 40]), "c")).toEqual(["a"]);
    expect(givesUp(kept(["a", 1, 40], ["b", 2, 140]), "b")).toEqual(["a"]);
    expect(givesUp(kept(["a", 1, 80], ["b", 2, 80]), "a")).toEqual(["b"]);
  });
});

describe("window visibility", () => {
  it("marks the document while the window is hidden", () => {
    const target = new EventTarget();
    const page = Object.assign(target, {
      visibilityState: "visible" as DocumentVisibilityState,
      documentElement: { dataset: {} as DOMStringMap },
    });
    const unbind = bindVisibility(page as unknown as Parameters<typeof bindVisibility>[0]);
    expect(page.documentElement.dataset.visibility).toBeUndefined();
    page.visibilityState = "hidden";
    target.dispatchEvent(new Event("visibilitychange"));
    expect(page.documentElement.dataset.visibility).toBe("hidden");
    unbind();
    expect(page.documentElement.dataset.visibility).toBeUndefined();
  });

  it("checks on showing, and repeats only while the window is visible", () => {
    vi.useFakeTimers();
    try {
      const target = new EventTarget();
      const page = Object.assign(target, {
        visibilityState: "visible" as DocumentVisibilityState,
        documentElement: { dataset: {} as DOMStringMap },
      });
      const check = vi.fn();
      const stop = whileSeen(check, 1000, page as unknown as Parameters<typeof whileSeen>[2]);
      vi.advanceTimersByTime(2500);
      expect(check).toHaveBeenCalledTimes(2);
      page.visibilityState = "hidden";
      target.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(5000);
      expect(check).toHaveBeenCalledTimes(2);
      page.visibilityState = "visible";
      target.dispatchEvent(new Event("visibilitychange"));
      expect(check).toHaveBeenCalledTimes(3);
      vi.advanceTimersByTime(1000);
      expect(check).toHaveBeenCalledTimes(4);
      stop();
      vi.advanceTimersByTime(5000);
      target.dispatchEvent(new Event("visibilitychange"));
      expect(check).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("calls once a window stays hidden for the whole while, counting again after it shows", () => {
    vi.useFakeTimers();
    try {
      const target = new EventTarget();
      const page = Object.assign(target, {
        visibilityState: "hidden" as DocumentVisibilityState,
        documentElement: { dataset: {} as DOMStringMap },
      });
      const turn = (state: DocumentVisibilityState) => {
        page.visibilityState = state;
        target.dispatchEvent(new Event("visibilitychange"));
      };
      const hidden = vi.fn();
      onceHiddenFor(hidden, 2000, page as unknown as Parameters<typeof onceHiddenFor>[2]);
      // A window that opens hidden and shows within the while is not counted.
      vi.advanceTimersByTime(1500);
      turn("visible");
      vi.advanceTimersByTime(5000);
      turn("hidden");
      vi.advanceTimersByTime(1999);
      expect(hidden).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(hidden).toHaveBeenCalledTimes(1);
      turn("visible");
      turn("hidden");
      vi.advanceTimersByTime(5000);
      expect(hidden).toHaveBeenCalledTimes(1);

      const stopped = vi.fn();
      const stop = onceHiddenFor(
        stopped,
        2000,
        page as unknown as Parameters<typeof onceHiddenFor>[2],
      );
      stop();
      vi.advanceTimersByTime(5000);
      expect(stopped).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the kept lists", () => {
  const workspace = {
    workspaceId: "wsp_1",
    projectId: "prj_1",
    repositoryName: "web",
    branch: "lervo/a-123456",
    title: null,
    provider: "claude",
    conversationMode: "native",
    sessionId: "session-1",
    preparedAt: "2026-11-24T01:00:00Z",
  } as const;
  const lists = { workspaces: [workspace], repositories: [{ projectId: "prj_1", name: "web" }] };

  it("keep the last lists across launches", () => {
    const storage = memory();
    localLists(storage).save(lists);
    expect(localLists(storage).load()).toEqual(lists);
  });

  it("read nothing from another format, malformed JSON, or an invalid entry", () => {
    const storage = memory();
    expect(localLists(storage).load()).toBeNull();
    storage.setItem("lervo.lists", JSON.stringify({ format: 2, ...lists }));
    expect(localLists(storage).load()).toBeNull();
    storage.setItem("lervo.lists", "{");
    expect(localLists(storage).load()).toBeNull();
    const broken = { ...lists, workspaces: [{ ...workspace, sessionId: 7 }] };
    storage.setItem("lervo.lists", JSON.stringify({ format: 1, ...broken }));
    expect(localLists(storage).load()).toBeNull();
  });

  it("drop lists too large to keep, and keep the previous copy when a write is refused", () => {
    const storage = memory();
    const cache = localLists(storage);
    cache.save(lists);
    const huge = { ...lists, workspaces: [{ ...workspace, title: "x".repeat(600 * 1024) }] };
    cache.save(huge);
    expect(cache.load()).toBeNull();
    cache.save(lists);
    const refusing = {
      ...storage,
      setItem: () => {
        throw new Error("quota");
      },
    } as Storage;
    expect(() => localLists(refusing).save({ ...lists, repositories: [] })).not.toThrow();
    expect(cache.load()).toEqual(lists);
  });
});
