// A copy of what the core answered last, kept for the next launch in the webview's local storage.

/** The stored format; another version is ignored and replaced at the next save. */
const FORMAT = 1;
/** The most a stored copy may take, in UTF-16 code units; a larger one is dropped, never cut. */
const MAX_LENGTH = 512 * 1024;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Whether `value` is a record whose `fields` all hold text. */
export const hasTexts = (
  value: unknown,
  fields: readonly string[],
): value is Record<string, unknown> =>
  isRecord(value) &&
  fields.every((field) => typeof value[field] === "string" && value[field].length > 0);

/**
 * The copy under `key`. `read` checks what was stored and answers null for what it cannot use, as
 * does another format or malformed JSON. A copy equal to the stored one is not written again, since
 * the core answers the same lists many times.
 */
export function keptCopy<Value extends object>(
  storage: Storage,
  key: string,
  read: (stored: Record<string, unknown>) => Value | null,
): { load(): Value | null; save(value: Value): void } {
  return {
    load() {
      try {
        const stored: unknown = JSON.parse(storage.getItem(key) ?? "null");
        return isRecord(stored) && stored.format === FORMAT ? read(stored) : null;
      } catch {
        return null;
      }
    },
    save(value) {
      const serialized = JSON.stringify({ format: FORMAT, ...value });
      try {
        if (serialized.length > MAX_LENGTH) storage.removeItem(key);
        else if (serialized !== storage.getItem(key)) storage.setItem(key, serialized);
      } catch {
        // A full or refused storage keeps the previous copy; the core still answers each launch.
      }
    },
  };
}
