/**
 * How long something has run, to the minute, as a list that moves on every 30 seconds shows it:
 * under a minute reads `<1m`, then `12m`, then `1h 5m`. Seconds would lag by up to half a minute
 * and jump by 30 (Mira, #944).
 */
export type RunningFor = { shape: "under" | "m" | "h" | "hm"; hours: number; minutes: number };

export function runningForOf(ms: number): RunningFor {
  const total = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  const shape = total === 0 ? "under" : hours === 0 ? "m" : minutes === 0 ? "h" : "hm";
  return { shape, hours, minutes };
}
