// Finds the whole objects in a JSON text that does not read as a whole: cut short, damaged in the
// middle, or past the size a reader takes. One pass, so a full file costs about what parsing does.

/** The longest object looked at. A launch record is about 1 KB. */
const OBJECT_CHARACTERS = 64 * 1024;

function parsed(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Every object in `text` that parses by itself and that `accepts` takes, in the order they end. A
 * JSON string never holds a line break, so a quote lost to damage misleads the scan only to the end
 * of its line.
 */
export function wholeObjectsIn<T>(text: string, accepts: (value: unknown) => value is T): T[] {
  const found: T[] = [];
  const opened: number[] = [];
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "\n") quoted = false;
    else if (quoted && character === "\\") index += 1;
    else if (character === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (character === "{") opened.push(index);
    else if (character === "}") {
      const start = opened.pop();
      if (start === undefined || index - start >= OBJECT_CHARACTERS) continue;
      const value = parsed(text.slice(start, index + 1));
      if (accepts(value)) found.push(value);
    }
  }
  return found;
}
