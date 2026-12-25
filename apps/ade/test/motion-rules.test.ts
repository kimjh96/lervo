import { describe, expect, it } from "vitest";

import { againstBaseline, brokenRules, DWELL_MS } from "../scripts/motion-rules.mjs";

interface Frame {
  t: number;
  values?: Record<string, number>;
  separators?: { at: number; before: number; after: number }[];
  whole?: number;
  boxes?: Record<string, [number, number, number, number]>;
  changes?: number;
  leaving?: { opacity: number; width: number } | null;
  loops?: string[];
}

/** Frames every 16 ms from 0, each from what `at` says about its time. */
const frames = (until: number, at: (t: number) => Omit<Frame, "t">) =>
  Array.from({ length: until / 16 + 1 }, (_, index) => {
    const t = index * 16;
    return { values: {}, separators: [], boxes: {}, changes: 0, loops: [], ...at(t), t };
  });

const ramp = (t: number, start: number, length = 200) =>
  Math.min(1, Math.max(0, (t - start) / length));

const broken = (scene: Record<string, unknown>, played: Frame[]) =>
  brokenRules(played, { rules: [], ...scene }).map((result) => result.rule);

describe("the motion rules", () => {
  it("rule 1 lets only the last of a burst show past half", () => {
    const passing = frames(400, (t) => ({ values: { B: t < 48 ? ramp(t, 0) : 0 } }));
    expect(broken({ rules: [1], passing: ["B"] }, passing)).toEqual([]);
    const flashing = frames(400, (t) => ({ values: { B: t === 48 ? 1 : 0 } }));
    expect(broken({ rules: [1], passing: ["B"] }, flashing)).toEqual([1]);
  });

  it("rule 2 keeps what showed whole for the dwell", () => {
    const stays = frames(1200, (t) => ({ values: { A: t < 200 + DWELL_MS ? ramp(t, 0) : 0 } }));
    expect(broken({ rules: [2], seen: "A" }, stays)).toEqual([]);
    const leaves = frames(1200, (t) => ({ values: { A: t < 400 ? ramp(t, 0) : 0 } }));
    expect(broken({ rules: [2], seen: "A" }, leaves)).toEqual([2]);
  });

  it("rule 3 crosses the old and the new on one clock and continues a cut-off fade", () => {
    const crossing = frames(400, (t) => ({ values: { A: 1 - ramp(t, 0), B: ramp(t, 0) } }));
    expect(broken({ rules: [3], crosses: true }, crossing)).toEqual([]);
    // The old leaving before the new arrives empties the place between them.
    const sequential = frames(400, (t) => ({
      values: { A: 1 - ramp(t, 0, 120), B: ramp(t, 120) },
    }));
    expect(broken({ rules: [3], crosses: true }, sequential)).toEqual([3]);
    // The new arriving on its own clock shows both nearly whole.
    const late = frames(400, (t) => ({ values: { A: 1 - ramp(t, 100), B: ramp(t, 0) } }));
    expect(broken({ rules: [3], crosses: true }, late)).toEqual([3]);
    // Old content swapped for the new in one frame sums to 1 in every frame, yet crosses nothing.
    const changes = { rules: [3], crosses: true, events: [[0, 1]] };
    expect(broken(changes, crossing)).toEqual([]);
    const swapped = frames(400, (t) => ({ values: { A: t > 0 ? 0 : 1, B: t > 0 ? 1 : 0 } }));
    expect(broken(changes, swapped)).toEqual([3]);
    // A place that empties or fills crosses nothing.
    expect(broken({ rules: [3] }, sequential)).toEqual([]);
    // But no place shows two contents whole, whether or not its scene crosses.
    const both = frames(200, () => ({ values: { "is running": 1, "3 calls": 1 } }));
    expect(broken({ rules: [3] }, both)).toEqual([3]);
    expect(broken({ rules: [3] }, late)).toEqual([3]);
    const cut = { value: "A", at: 64 };
    const continues = frames(400, (t) => ({
      values: { A: t < 64 ? ramp(t, 0) : Math.max(0, 0.32 - ramp(t, 64)) },
    }));
    expect(broken({ rules: [3], interrupted: cut }, continues)).toEqual([]);
    const flashes = frames(400, (t) => ({
      values: { A: t < 64 ? ramp(t, 0) : 1 - ramp(t, 64) },
    }));
    expect(broken({ rules: [3], interrupted: cut }, flashes)).toEqual([3]);
  });

  it("rule 3 moves a value at rest one way only, with no endless animation", () => {
    const rest = { rules: [3], rests: [{ value: "ring", from: 160 }] };
    const breath = (t: number) => 0.75 + 0.25 * Math.cos(t / 100);
    // From the breath it reached, the ring goes straight to its still strength.
    const straight = frames(480, (t) => ({
      values: { ring: t < 160 ? breath(t) : breath(160) + (0.45 - breath(160)) * ramp(t, 160) },
      loops: t < 160 ? ["ring"] : [],
    }));
    expect(broken(rest, straight)).toEqual([]);
    // A ring that brightens first on its way down, as one whose two parts multiply did.
    const swells = frames(480, (t) => ({
      values: {
        ring:
          t < 160
            ? breath(t)
            : breath(160) + 0.1 * Math.sin(Math.PI * ramp(t, 160)) - 0.2 * ramp(t, 160),
      },
    }));
    expect(broken(rest, swells)).toEqual([3]);
    // A breath that keeps running once the ring stopped, even where nothing shows it.
    const runs = frames(480, (t) => ({
      values: { ring: t < 160 ? breath(t) : 0 },
      loops: ["ring"],
    }));
    expect(broken(rest, runs)).toEqual([3]);
    // A ring that brightens by less than a person sees in each frame, and more over many, goes
    // back against its way all the same (Orin, 2026-12-07).
    const creeps = frames(480, (t) => ({
      values: {
        ring:
          t < 160
            ? 0.52
            : t < 320
              ? 0.52 + 0.0045 * ((t - 160) / 16)
              : 0.565 - (0.565 - 0.45) * ramp(t, 320, 160),
      },
    }));
    expect(broken(rest, creeps)).toEqual([3]);
  });

  it("rule 3 holds a value at rest to the strength and time it names", () => {
    const rest = { rules: [3], rests: [{ value: "ring", from: 160, to: 0.45, by: 392 }] };
    const going = (length: number) =>
      frames(480, (t) => ({ values: { ring: 0.52 + (0.45 - 0.52) * ramp(t, 160, length) } }));
    expect(broken(rest, going(200))).toEqual([]);
    // A motion slower than its token still moves one way, but stands short of its strength late.
    expect(broken(rest, going(1000))).toEqual([3]);
    // One that ends anywhere else never rests at its strength.
    const short = frames(480, (t) => ({ values: { ring: 0.52 - 0.04 * ramp(t, 160) } }));
    expect(broken(rest, short)).toEqual([3]);
    // A scene read only until before its time tests no rest.
    expect(broken(rest, going(200).slice(0, 20))).toEqual([3]);
  });

  it("rule 3 lets a value leave only at the strength it had", () => {
    const leave = {
      rules: [3],
      beside: ["whole"],
      leavesAs: { value: "ring", as: "whole", from: 160 },
    };
    const fade = (t: number) => 1 - ramp(t, 160);
    const scales = frames(480, (t) => ({ values: { ring: 0.52 * fade(t), whole: fade(t) } }));
    expect(broken(leave, scales)).toEqual([]);
    // A ring that moved its strength as it went holds near it and falls late.
    const holds = frames(480, (t) => ({
      values: { ring: 0.52 * fade(t) * (1 + 0.5 * ramp(t, 160)), whole: fade(t) },
    }));
    expect(broken(leave, holds)).toEqual([3]);
  });

  it("rule 3 keeps a place that arrives with its holder on the holder's clock", () => {
    const scene = { rules: [3], together: ["Room", "List"] };
    const one = frames(400, (t) => ({ values: { Room: ramp(t, 0), List: ramp(t, 0) } }));
    expect(broken(scene, one)).toEqual([]);
    // The list's own fade inside the room's showed it at the square of the room's opacity.
    const twice = frames(400, (t) => ({ values: { Room: ramp(t, 0), List: ramp(t, 0) ** 2 } }));
    expect(broken(scene, twice)).toEqual([3]);
  });

  it("rule 4 moves a space over frames, and never as an element joins or leaves", () => {
    const box = (width: number): [number, number, number, number] => [0, 0, width, 20];
    // The element joins at 16 ms, after a frame without it.
    const smooth = frames(400, (t) => ({
      boxes: { place: box(26 * ramp(t, 16)) },
      changes: t === 16 ? 1 : 0,
    }));
    expect(broken({ rules: [4], probes: ["place.w"] }, smooth)).toEqual([]);
    const gap = frames(400, (t) => ({
      boxes: { place: box(t < 16 ? 0 : 6 + 20 * ramp(t, 16)) },
      changes: t === 16 ? 1 : 0,
    }));
    expect(broken({ rules: [4], probes: ["place.w"] }, gap)).toEqual([4]);
    const jump = frames(400, (t) => ({ boxes: { place: box(t < 96 ? 0 : 26) } }));
    expect(broken({ rules: [4], probes: ["place.w"] }, jump)).toEqual([4]);
    // A space that closes and opens again ends where it started; how far it went is its change.
    const closing = (t: number) => (t < 96 ? t / 96 : Math.max(0, 1 - (t - 96) / 192));
    const back = frames(400, (t) => ({ boxes: { place: box(26 - 12 * closing(t)) } }));
    expect(broken({ rules: [4], probes: ["place.w"] }, back)).toEqual([]);
    // A space that dips and jumps back on its way to its end moves too far in one frame.
    const dips = frames(400, (t) => ({ boxes: { place: box(t < 96 ? 170 : t < 112 ? 1 : 57) } }));
    expect(broken({ rules: [4], probes: ["place.w"] }, dips)).toEqual([4]);
    // A space that changes once never closes on the way and opens again.
    const reopens = frames(800, (t) => ({
      boxes: { place: box(t < 300 ? 170 * (1 - ramp(t, 0)) : 57 * ramp(t, 300)) },
    }));
    expect(broken({ rules: [4], probes: ["place.w"] }, reopens)).toEqual([]);
    expect(broken({ rules: [4], probes: ["place.w"], once: true }, reopens)).toEqual([4]);
    const snaps = frames(400, (t) => ({ boxes: { place: box(t >= 96 && t < 128 ? 14 : 26) } }));
    expect(broken({ rules: [4], probes: ["place.w"] }, snaps)).toEqual([4]);
  });

  it("fails every rule of a scene whose probe the frames do not hold", () => {
    const box: [number, number, number, number] = [0, 0, 26, 20];
    const held = frames(400, () => ({ boxes: { place: box } }));
    expect(broken({ rules: [3, 4], probes: ["place.w"] }, held)).toEqual([]);
    const missing = frames(400, () => ({ boxes: {} }));
    expect(broken({ rules: [3, 4], probes: ["place.w"] }, missing)).toEqual([3, 4]);
    // Before its mount, a scene's probe may be missing.
    const mounted = frames(400, (t) => ({ boxes: t < 32 ? {} : { place: box } }));
    expect(
      broken({ rules: [4], probes: ["place.w"], mount: 32, events: [[32, 1]] }, mounted),
    ).toEqual([]);
  });

  it("rule 5 lets nothing move after the first paint until the next change", () => {
    const box = (height: number): [number, number, number, number] => [0, 0, 100, height];
    const scene = { rules: [5], mount: 32, events: [[32, 1]], probes: ["place.h"] };
    // Nothing shows before the mount; then it paints once and stays.
    const once = frames(400, (t) => ({ boxes: t < 32 ? {} : { place: box(40) } }));
    expect(broken(scene, once)).toEqual([]);
    const corrected = frames(400, (t) => ({
      boxes: t < 32 ? {} : { place: box(40 + 80 * ramp(t, 48)) },
    }));
    expect(broken(scene, corrected)).toEqual([5]);
    const late = frames(400, (t) => ({ boxes: t < 32 ? {} : { place: box(t < 96 ? 40 : 120) } }));
    expect(broken(scene, late)).toEqual([5]);
    expect(
      broken(
        scene,
        frames(400, () => ({})),
      ),
    ).toEqual([5]);
    // A later change brings a live arrival, which opens its space under rule 4, not rule 5.
    const live = {
      ...scene,
      events: [
        [32, 1],
        [96, 2],
      ],
    };
    const arrives = frames(400, (t) => ({
      boxes: t < 32 ? {} : { place: box(40 + 80 * ramp(t, 96)) },
    }));
    expect(broken(live, arrives)).toEqual([]);
    expect(broken(live, corrected)).toEqual([5]);
    // The profile's section that opens over 200 ms when its data arrives keeps rules 4 and 5.
    const opens = frames(400, (t) => ({
      boxes: t < 32 ? {} : { place: box(40 + 85.5 * ramp(t, 96)) },
      changes: t === 32 || t === 96 ? 1 : 0,
    }));
    expect(broken({ ...live, rules: [4, 5] }, opens)).toEqual([]);
    const drops = frames(400, (t) => ({
      boxes: t < 32 ? {} : { place: box(t < 96 ? 40 : 125.5) },
      changes: t === 32 || t === 96 ? 1 : 0,
    }));
    expect(broken({ ...live, rules: [4, 5] }, drops)).toEqual([4]);
  });

  it("rule 6 lets a separator show no more than a name on each side", () => {
    const together = frames(400, (t) => ({
      separators: [{ at: 1 - ramp(t, 0), before: 1, after: 1 - ramp(t, 0) }],
    }));
    expect(broken({ rules: [6] }, together)).toEqual([]);
    const alone = frames(400, (t) => ({
      separators: [{ at: 1 - ramp(t, 0), before: 1, after: (1 - ramp(t, 0)) ** 2 }],
    }));
    expect(broken({ rules: [6] }, alone)).toEqual([6]);
    // "Ada, Ben, Cleo" loses Ben: Ada and Cleo stay with one comma between them, not none.
    const separator = { at: 1, before: 1, after: 1 };
    const one = frames(400, () => ({ separators: [separator], whole: 2 }));
    expect(broken({ rules: [6] }, one)).toEqual([]);
    const none = frames(400, () => ({ separators: [], whole: 2 }));
    expect(broken({ rules: [6] }, none)).toEqual([6]);
    // A leaving name's comma fades at the name's opacity, never ahead of it, though clipping may
    // hide it first.
    const name = (t: number) => 1 - ramp(t, 0);
    const clipped = frames(400, (t) => ({
      separators: [{ at: 0, before: 1, after: name(t) / 2, opacity: name(t), beside: name(t) }],
    }));
    expect(broken({ rules: [6] }, clipped)).toEqual([]);
    const ahead = frames(400, (t) => ({
      separators: [
        { at: 0, before: 1, after: name(t), opacity: 1 - ramp(t, 0, 120), beside: name(t) },
      ],
    }));
    expect(broken({ rules: [6] }, ahead)).toEqual([6]);
    // A leaving item keeps its width while it shows, and closes only once it is gone.
    const fadesFirst = frames(400, (t) => ({
      leaving: { opacity: 1 - ramp(t, 0, 120), width: t < 128 ? 120 : 120 * (1 - ramp(t, 128)) },
    }));
    expect(broken({ rules: [6] }, fadesFirst)).toEqual([]);
    const closesAtOnce = frames(400, (t) => ({
      leaving: { opacity: 1 - ramp(t, 0), width: 120 * (1 - ramp(t, 0)) },
    }));
    expect(broken({ rules: [6] }, closesAtOnce)).toEqual([6]);
    // A scene that names the leaving item but never finds it fails.
    const reading = { leaving: "[data-leaving]" };
    expect(
      broken(
        { rules: [6], reading },
        frames(400, () => ({ leaving: null })),
      ),
    ).toEqual([6]);
    // A comma that stays never stands whole after a name that has gone.
    const floats = frames(400, (t) => ({
      separators: [
        {
          at: 1,
          before: 1,
          after: 1,
          opacity: 1,
          beside: 1 - ramp(t, 0, 120),
          previous: 1 - ramp(t, 0, 120),
        },
      ],
    }));
    expect(broken({ rules: [6] }, floats)).toEqual([6]);
  });

  it("lets the baseline only shrink", () => {
    const known = ["a:1", "b:2", "c:3"];
    expect(againstBaseline(["a:1"], ["a:1"], known)).toEqual([]);
    expect(againstBaseline(["a:1", "b:2"], ["a:1"], known)).toEqual([
      "b:2 fails and is not in the baseline",
    ]);
    expect(againstBaseline([], ["a:1"], known)).toEqual([
      "a:1 passes now; remove it from the baseline",
    ]);
    expect(againstBaseline([], ["z:9"], known)).toEqual([
      "z:9 in the baseline names no scene and rule",
    ]);
  });
});
