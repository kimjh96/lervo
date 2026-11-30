/**
 * How long something took, as the units a person reads: at most the two largest units that are not
 * zero, so a minute reads `1m` rather than `1m 0s`, and past an hour the seconds drop out, as in
 * `2h 3m`. `shape` names the units the message shows; the counts it does not name are zero or
 * dropped.
 */
export type Elapsed = {
  shape: "h" | "hm" | "m" | "ms" | "s";
  hours: number;
  minutes: number;
  seconds: number;
};

/** The elapsed units of `ms`, rounded to the nearest whole second. */
export function elapsedOf(ms: number): Elapsed {
  const total = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const shape =
    hours > 0 ? (minutes > 0 ? "hm" : "h") : minutes > 0 ? (seconds > 0 ? "ms" : "m") : "s";
  return { shape, hours, minutes, seconds };
}
