// One attention instruction line, cut to the bytes a compact context line may take.
const MAXIMUM_LINE_BYTES = 600;

export function boundedAttentionLine(value: string): string {
  if (Buffer.byteLength(value) <= MAXIMUM_LINE_BYTES) return value;
  let end = value.length;
  while (Buffer.byteLength(`${value.slice(0, end)}…`) > MAXIMUM_LINE_BYTES) end -= 1;
  return `${value.slice(0, end)}…`;
}
