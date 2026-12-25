import { gunzipSync, gzipSync } from "node:zlib";

/**
 * A preimage stored as its difference from the content an effect wrote (ADR-0916). A restore runs
 * only while the path still holds that content, so the difference is all a backup has to keep.
 *
 * The bytes are gzip over: the length of the operations as UInt32LE, the operations as JSON, and
 * the literal bytes. An operation is `[offset, length]`, a copy from the written content, or a
 * number, the count of literal bytes to take next.
 */
type DeltaOperation = readonly [offset: number, length: number] | number;

const BLOCK = 32;
const MULTIPLIER = 0x01000193;
const SLOT_MULTIPLIER = 0x9e3779b1;
const HEADER_BYTES = 4;
/** What the byte leaving the rolling window was multiplied by. */
const LEAVING_FACTOR = Array.from({ length: BLOCK - 1 }).reduce<number>(
  (factor) => Math.imul(factor, MULTIPLIER),
  1,
);

function blockHash(bytes: Uint8Array, start: number): number {
  let value = 0;
  for (let index = start; index < start + BLOCK; index += 1)
    value = (Math.imul(value, MULTIPLIER) + bytes[index]!) | 0;
  return value;
}

/** Where each aligned block of `base` starts, by the block's hash; the first in a slot stays. */
class BlockIndex {
  readonly #offsets: Int32Array;
  readonly #shift: number;

  constructor(base: Uint8Array) {
    const blocks = Math.floor(base.length / BLOCK);
    const bits = Math.max(1, Math.ceil(Math.log2(blocks * 2 + 1)));
    this.#offsets = new Int32Array(2 ** bits).fill(-1);
    this.#shift = 32 - bits;
    for (let block = 0; block < blocks; block += 1) {
      const slot = this.#slot(blockHash(base, block * BLOCK));
      if (this.#offsets[slot] === -1) this.#offsets[slot] = block * BLOCK;
    }
  }

  find(hash: number): number {
    return this.#offsets[this.#slot(hash)]!;
  }

  #slot(hash: number): number {
    return Math.imul(hash, SLOT_MULTIPLIER) >>> this.#shift;
  }
}

/** How many bytes from `baseStart` and `targetStart` on are equal. */
function equalBytes(
  base: Uint8Array,
  baseStart: number,
  target: Uint8Array,
  targetStart: number,
): number {
  const limit = Math.min(base.length - baseStart, target.length - targetStart);
  let length = 0;
  while (length < limit && base[baseStart + length] === target[targetStart + length]) length += 1;
  return length;
}

/** Lists the copies and literals that build `target` from `base`. */
function deltaOperations(
  base: Uint8Array,
  target: Uint8Array,
): { operations: DeltaOperation[]; literals: Uint8Array[] } {
  const operations: DeltaOperation[] = [];
  const literals: Uint8Array[] = [];
  const index = new BlockIndex(base);
  let position = 0;
  let literalStart = 0;
  // The base offset that lines up with `position` when only bytes changed since the last copy.
  let aligned = 0;
  let hash: number | null = null;
  const literalUntil = (end: number): void => {
    if (end === literalStart) return;
    operations.push(end - literalStart);
    literals.push(target.subarray(literalStart, end));
  };
  while (position + BLOCK <= target.length) {
    hash ??= blockHash(target, position);
    let source = aligned;
    let length = equalBytes(base, source, target, position);
    if (length < BLOCK) {
      source = index.find(hash);
      length = source === -1 ? 0 : equalBytes(base, source, target, position);
    }
    if (length < BLOCK) {
      const entering = target[position + BLOCK];
      hash =
        entering === undefined
          ? null
          : (Math.imul(hash - Math.imul(target[position]!, LEAVING_FACTOR), MULTIPLIER) +
              entering) |
            0;
      position += 1;
      aligned = Math.min(aligned + 1, base.length);
      continue;
    }
    let start = position;
    while (start > literalStart && source > 0 && base[source - 1] === target[start - 1]) {
      start -= 1;
      source -= 1;
      length += 1;
    }
    literalUntil(start);
    operations.push([source, length]);
    position = start + length;
    literalStart = position;
    aligned = source + length;
    hash = null;
  }
  literalUntil(target.length);
  return { operations, literals };
}

/** The bytes that turn `base` back into `target`. */
export function encodeDelta(base: Uint8Array, target: Uint8Array): Buffer {
  const { operations, literals } = deltaOperations(base, target);
  const listed = Buffer.from(JSON.stringify(operations));
  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt32LE(listed.length);
  return gzipSync(Buffer.concat([header, listed, ...literals]));
}

/** Rebuilds the content `encodeDelta` was given as `target`; the caller checks its hash. */
export function applyDelta(base: Uint8Array, delta: Uint8Array): Buffer {
  const bytes = gunzipSync(delta);
  const listedEnd = HEADER_BYTES + bytes.readUInt32LE(0);
  const operations = JSON.parse(
    bytes.subarray(HEADER_BYTES, listedEnd).toString("utf8"),
  ) as DeltaOperation[];
  let literal = listedEnd;
  const parts = operations.map((operation) => {
    if (typeof operation !== "number")
      return base.subarray(operation[0], operation[0] + operation[1]);
    literal += operation;
    return bytes.subarray(literal - operation, literal);
  });
  return Buffer.concat(parts);
}
