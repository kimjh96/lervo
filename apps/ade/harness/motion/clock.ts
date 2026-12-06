// The motion harness's clock (ADE motion, "The six motion rules"). A driver installs a fake clock
// for timers, so this module moves every animation on the page to the same virtual time instead:
// an animation keeps running, so components that ask whether a move still runs read what they read
// in the app, but it runs so slowly that real time cannot move it between two reads. A slow runner
// therefore reads the same frames as a fast one.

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

/** Properties whose animation moves layout or position, as opposed to fading. */
const MOVING = /^(width|height|margin|padding|transform|translate|scale|inset|top|left)/u;

const movesLayout = (animation: Animation): boolean => {
  const effect = animation.effect;
  if (!(effect instanceof KeyframeEffect)) return false;
  return effect
    .getKeyframes()
    .some((frame) => Object.keys(frame).some((property) => MOVING.test(property)));
};

/**
 * Moves every animation on the page to virtual time `now`, in milliseconds. One that started since
 * the last tick starts now; one a component reversed turns where the last tick left it. Returns
 * how many animations that move layout advanced since the last tick.
 */
export function tick(now: number): number {
  let moved = 0;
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
    const end = animation.effect?.getComputedTiming().endTime;
    const length = typeof end === "number" ? end : Number.POSITIVE_INFINITY;
    const time = Math.min(length, Math.max(0, track.from + sign * (now - track.anchor)));
    if (time !== track.last && movesLayout(animation)) moved += 1;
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
  return moved;
}
