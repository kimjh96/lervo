// Between which readings a time rose (ADR-1224). Pure.

/** One more reading on either side, since one reading alone does not place a change. */
const MARGIN = 1;

/**
 * Where `values`, oldest first, went from about `before` to about `after`: `{ first, last }`, the
 * least and the greatest index that the first risen value may have. Each value counts as risen or not
 * by which of the two it is nearer to, so an old fall is no rise, and one low reading after the
 * change does not move it.
 */
export function riseIn(values, before, after) {
  const sums = [0];
  for (const value of values) {
    const risen = Math.min(1, Math.max(0, (value - before) / (after - before)));
    sums.push(sums.at(-1) + 2 * risen - 1);
  }
  const least = Math.min(...sums);
  const near = (sum) => sum - least <= MARGIN;
  return { first: sums.findIndex(near), last: sums.findLastIndex(near) };
}

/**
 * The commits that the rise lies between: `{ from, to }`. `readings` are `{ value, revision }`. When
 * every one of them had risen already, it came after `level`, where the time was last low.
 */
export function commitsOfRise(readings, level, after) {
  const { first, last } = riseIn(
    readings.map(({ value }) => value),
    level.value,
    after,
  );
  return {
    from: first === 0 ? level.revision : readings[first - 1].revision,
    to: readings[Math.min(last, readings.length - 1)].revision,
  };
}
