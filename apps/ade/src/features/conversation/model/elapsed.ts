/**
 * How long something took, as the units a person reads: at most the two largest units that are not
 * zero, so a minute reads `1m` rather than `1m 0s`, and past an hour the seconds drop out, as in
 * `2h 3m`. Hours do not turn into days, so a day and an hour reads `25h`. Nothing at all reads
 * `0s`. `shape` names the units the message shows; the counts it does not name are zero or dropped.
 */
export type Elapsed = {
  shape: "h" | "hm" | "m" | "ms" | "s";
  hours: number;
  minutes: number;
  seconds: number;
};

/**
 * The elapsed units of `ms`, rounded down to the whole second, so the time never reads longer than
 * it was: 59.6 seconds reads `59s`.
 */
export function elapsedOf(ms: number): Elapsed {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const shape =
    hours > 0 ? (minutes > 0 ? "hm" : "h") : minutes > 0 ? (seconds > 0 ? "ms" : "m") : "s";
  return { shape, hours, minutes, seconds };
}
