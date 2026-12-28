/** Whether an object has every expected key and no other, apart from the optional ones. */
export function hasExactKeys(
  value: object,
  expected: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(value);
  return (
    expected.every((key) => keys.includes(key)) &&
    keys.every((key) => expected.includes(key) || optional.includes(key))
  );
}
