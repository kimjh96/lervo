// The motion harness's clock (ADE motion, "The six motion rules"). A driver installs a fake clock
// for timers, so this module moves every animation on the page to the same virtual time instead:
// an animation keeps running, so components that ask whether a move still runs read what they read
// in the app, but it runs so slowly that real time cannot move it between two reads, from the
// change that starts it on. A slow runner therefore reads the same frames as a fast one.

/** How fast an animation runs in real time between two reads: slow enough to stand still. */
const STILL = 1e-6;

interface Track {
  /** The virtual time and the animation's own time it was last anchored at. */
  anchor: number;
  from: number;
  /** 1 while it plays forward, -1 once a component reversed it. */
  sign: number;
  /** The animation's own time the last tick set. */
  last: number;
  /** The virtual time of the last tick that saw it. */
  seen: number;
}

const tracks = new WeakMap<Animation, Track>();

/**
 * Stops every animation that runs at real speed where it stands, until the next tick moves it. A
 * change starts its animations at real speed, and until a tick saw them real time moved them: a
 * loaded runner that took longer than a fade between a change and its first frame read the fade
 * as finished and gone, so the launch scene read the arriving frame whole with the leaving mark
 * (CI, #1451). A harness holds them right after each change and each rendering update it waits for.
 */
export function hold(): void {
  for (const animation of document.getAnimations()) {
    if (!starts.has(animation)) starts.set(animation, startsAt(animation));
    if (animation.playState === "paused" || animation.playState === "finished") continue;
    const rate = animation.playbackRate;
    if (Math.abs(rate) !== STILL) animation.playbackRate = (rate < 0 ? -1 : 1) * STILL;
  }
}

/** Where each animation the first hold that saw it found it starts, before any tick moves it. */
const starts = new WeakMap<Animation, number>();

/**
 * Where an animation starts: at the time the page gave it while its play is still pending, since
 * real time has not moved it yet, and otherwise at its beginning, since real time may have. A
 * status ring drawn already breathing takes up the time of the breath on the screen before its
 * first frame, which the app keeps; started at 0 here, it read as a breath of its own
 * (pli_e2774af5).
 */
function startsAt(animation: Animation): number {
  const time = animation.currentTime;
  return animation.pending && typeof time === "number" ? time : 0;
}

/** How far an animation's own time may differ from the last tick's before it counts as a seek. */
const SEEK_MS = 0.5;

/**
 * Moves every animation on the page to virtual time `now`, in milliseconds. One that started since
 * the last tick starts now; one a component reversed turns where the last tick left it; one a
 * component moved to another time, as a place that starts its leavings again on a new clock does,
 * runs on from that time now.
 */
export function tick(now: number): void {
  for (const animation of document.getAnimations()) {
    const sign = animation.playbackRate < 0 ? -1 : 1;
    let track = tracks.get(animation);
    if (track === undefined) {
      const from = starts.get(animation) ?? 0;
      track = { anchor: now, from, sign, last: from, seen: now };
      tracks.set(animation, track);
    } else if (track.sign !== sign) {
      track = { anchor: track.seen, from: track.last, sign, last: track.last, seen: track.seen };
      tracks.set(animation, track);
    } else if (
      typeof animation.currentTime === "number" &&
      animation.playState !== "finished" &&
      Math.abs(animation.currentTime - track.last) > SEEK_MS
    ) {
      track = { anchor: now, from: animation.currentTime, sign, last: track.last, seen: now };
      tracks.set(animation, track);
    }
    // A paused animation, such as a still status's breath, keeps its time, as it does in the app,
    // and goes on from it once it plays again.
    if (animation.playState === "paused") {
      track.anchor = now;
      track.from = track.last;
      track.seen = now;
      continue;
    }
    const end = animation.effect?.getComputedTiming().endTime;
    const length = typeof end === "number" ? end : Number.POSITIVE_INFINITY;
    const time = Math.min(length, Math.max(0, track.from + sign * (now - track.anchor)));
    track.last = time;
    track.seen = now;
    const done = sign > 0 ? time >= length : time <= 0;
    try {
      if (done) {
        if (animation.playState !== "finished") {
          animation.playbackRate = sign;
          animation.finish();
        }
      } else {
        if (Math.abs(animation.playbackRate) !== STILL) animation.playbackRate = sign * STILL;
        animation.currentTime = time;
      }
    } catch {
      // An animation that cannot finish, such as one that loops, keeps its time.
    }
  }
}
