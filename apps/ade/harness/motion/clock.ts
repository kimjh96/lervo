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
    if (animation.playState === "paused" || animation.playState === "finished") continue;
    const rate = animation.playbackRate;
    if (Math.abs(rate) !== STILL) animation.playbackRate = (rate < 0 ? -1 : 1) * STILL;
  }
}

/**
 * Moves every animation on the page to virtual time `now`, in milliseconds. One that started since
 * the last tick starts now; one a component reversed turns where the last tick left it; one a
 * component moved to another time, as a place that starts its leavings again on a new clock does,
 * runs on from that time once it plays again. A component moves a motion's time while it holds it
 * for its first frame, and once more by its start event, which moves a running motion back by the
 * time it ran before that event (`@lervo/ui` motion). A check page waits for the rendering update
 * that sends that event in the frame that made the motion, before the clock runs on, so after it
 * the time of a motion that runs is the clock's alone: the page's first-frame start runs on real
 * frames, and a tick that took what it wrote as a seek moved a word's crossing a real frame ahead
 * and a dot's color 48 ms back, as far as the runner's frames happened to fall (pli_1e92b09a).
 */
export function tick(now: number): void {
  for (const animation of document.getAnimations()) {
    const sign = animation.playbackRate < 0 ? -1 : 1;
    let track = tracks.get(animation);
    if (track === undefined) {
      track = { anchor: now, from: 0, sign, last: 0, seen: now };
      tracks.set(animation, track);
    } else if (track.sign !== sign) {
      track = { anchor: track.seen, from: track.last, sign, last: track.last, seen: track.seen };
      tracks.set(animation, track);
    }
    // A paused animation, such as a still status's breath, keeps its time, as it does in the app,
    // and goes on from it once it plays again. That time is its own: a motion that a change
    // started again is held at its new time until its first frame, and a track that kept the
    // time before the change started it a frame late, off the clock of what arrived with it. It
    // stands still too: the page releases a held motion on a real frame at full speed, and until
    // the next tick real time ran the dot's change of state to its end (pli_1e92b09a).
    if (animation.playState === "paused") {
      const kept = typeof animation.currentTime === "number" ? animation.currentTime : track.last;
      track.anchor = now;
      track.from = kept;
      track.last = kept;
      track.seen = now;
      if (Math.abs(animation.playbackRate) !== STILL) animation.playbackRate = sign * STILL;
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
