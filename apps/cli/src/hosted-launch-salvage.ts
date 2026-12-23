// Finds the whole objects in a JSON text that does not read as a whole: cut short, damaged in the
// middle, or past the size a reader takes. One pass, so a full file costs about what parsing does.

/** The longest object looked at. A launch record is about 1 KB. */
const OBJECT_CHARACTERS = 64 * 1024;

/** What JSON allows between two tokens. */
const BLANK: ReadonlySet<string> = new Set([" ", "\t", "\r", "\n"]);

function parsed(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** How many keys `value` holds, those of the objects in it included. */
function keyCount(value: unknown): number {
  if (value === null || typeof value !== "object") return 0;
  const inner = Object.values(value);
  return inner.reduce(
    (count: number, one) => count + keyCount(one),
    Array.isArray(value) ? 0 : inner.length,
  );
}

/**
 * Whether what stands around the object from `start` to `end` lets it be an entry of a list. A colon
 * before it makes it the value of a key. A key or a closing brace after it means the object around it
 * goes on, so its own opening brace is lost and it holds that object's first fields.
 */
function standsAsEntry(text: string, start: number, end: number): boolean {
  let before = start - 1;
  while (BLANK.has(text[before] ?? "")) before -= 1;
  let after = end;
  while (text[after] === "," || BLANK.has(text[after] ?? "")) after += 1;
  return text[before] !== ":" && text[after] !== '"' && text[after] !== "}";
}

/**
 * Every object in `text` that stands as an entry of a list, that parses by itself and that `accepts` takes, in the order they end. A
 * JSON string never holds a line break, so a quote lost to damage misleads the scan only to the end
 * of its line.
 *
 * An object that writes a key twice is left out: damage joined the front of one to the back of
 * another, and parsing would mix the two in silence. Each key writes one colon outside a string, so
 * such an object has more colons than keys. A join that repeats no key and stands as an entry cannot
 * be told from a whole object.
 */
export function wholeObjectsIn<T>(text: string, accepts: (value: unknown) => value is T): T[] {
  const found: T[] = [];
  const opened: { start: number; colons: number }[] = [];
  let colons = 0;
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "\n") quoted = false;
    else if (quoted && character === "\\") index += 1;
    else if (character === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (character === ":") colons += 1;
    else if (character === "{") opened.push({ start: index, colons });
    else if (character === "}") {
      const from = opened.pop();
      if (from === undefined || index - from.start >= OBJECT_CHARACTERS) continue;
      const value = parsed(text.slice(from.start, index + 1));
      if (
        accepts(value) &&
        keyCount(value) === colons - from.colons &&
        standsAsEntry(text, from.start, index + 1)
      ) {
        found.push(value);
      }
    }
  }
  return found;
}

/**
 * The object that starts at `start` in `text`, with only the keys before the damage in it: those up
 * to the first place that does not parse or that writes a key again. Null when none reads. What
 * follows that place may belong to another object.
 */
export function leadingFields(text: string, start: number): Record<string, unknown> | null {
  const own = text.slice(start, start + OBJECT_CHARACTERS);
  const ends = keyEnds(own);
  // Each longer start holds every shorter one, so the longest that reads is found by halving.
  let [low, high] = [0, ends.length];
  let found: Record<string, unknown> | null = null;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const { at, colons } = ends[middle]!;
    const value = parsed(`${own.slice(0, at)}}`);
    if (value !== undefined && keyCount(value) === colons) {
      found = value as Record<string, unknown>;
      low = middle + 1;
    } else high = middle;
  }
  return found;
}

/** Where each key's value of the object `text` starts with ends, and the colons before it. */
function keyEnds(text: string): { at: number; colons: number }[] {
  const ends: { at: number; colons: number }[] = [];
  let depth = 0;
  let colons = 0;
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "\n") quoted = false;
    else if (quoted && character === "\\") index += 1;
    else if (character === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (character === ":") colons += 1;
    else if (character === "{" || character === "[") depth += 1;
    else if (character === "," && depth === 1) ends.push({ at: index, colons });
    else if (character === "}" || character === "]") {
      if (depth === 1) return [...ends, { at: index, colons }];
      depth -= 1;
    }
  }
  return ends;
}
