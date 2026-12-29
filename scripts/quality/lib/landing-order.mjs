// Which of the waiting heads the next landing joins, and in which order (ADR-1097). The order comes
// from GitHub's own times, so every driver that reads the same queue picks the same heads.

/** How many heads one landing joins. Hand-made bundles joined 5 to 14 in the week before ADR-1047. */
export const LANDING_SIZE = 10;
/** How long the heads of a failed landing let the heads asked for after the failure go first. */
const FAILED_YIELD_MS = 3_600_000;

/** When the turn of a request comes. The queue's own writes count as asking. */
const turnOf = ({ askedAt, limit }) =>
  Date.parse(askedAt ?? 0) + (limit === undefined ? 0 : FAILED_YIELD_MS);

/** Urgent heads first, then by turn. */
const byTurn = (left, right) =>
  Number(right.urgent ?? false) - Number(left.urgent ?? false) ||
  turnOf(left) - turnOf(right) ||
  left.number - right.number;

/** The first of `requests` that fit one landing together, when each carries a `limit`. */
function withinLimits(requests) {
  const batch = [];
  let room = LANDING_SIZE;
  for (const request of requests) {
    const shared = Math.min(room, request.limit);
    if (batch.length + 1 > shared) continue;
    batch.push(request);
    room = shared;
  }
  return batch;
}

/**
 * The requests the next landing joins. After a landing of several heads failed, each carries half its
 * size as `limit`, so the failing head ends up alone. Such heads land only with each other: they may
 * hold a failure, and their limit takes no place from a head that never failed. The head whose turn
 * it is decides which of the two kinds lands.
 */
export function nextBatch(requests) {
  const waiting = requests.toSorted(byTurn);
  const failed = waiting.filter(({ limit }) => limit !== undefined);
  if (waiting.length > 0 && waiting[0] === failed[0]) return withinLimits(failed);
  return waiting.filter(({ limit }) => limit === undefined).slice(0, LANDING_SIZE);
}
