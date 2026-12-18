import { sha256 } from "./integrity.js";
import type { StoredConcept } from "./store-reader.js";
import type { KeyedPreparationProjection } from "./types.js";

const BUILD = "concept-sidecar-v1+yaml-2.9.0";
const fields = new Set([
  "schemaVersion",
  "conceptId",
  "title",
  "path",
  "ownership",
  "publicationStatus",
  "publicationLanguage",
  "freshness",
  "sourceUnitVersionIds",
  "assurance",
]);

/** Reuses decoding only. The reader still reads current bytes and validates every concept. */
export class ConceptSidecarCache {
  private readonly previous = new Map<string, unknown>();
  private readonly current = new Map<string, unknown>();
  private changed = false;
  readonly statistics = { reused: 0, decoded: 0 };

  constructor(loaded: KeyedPreparationProjection | null = null) {
    const header = loaded?.header as { build?: unknown } | null | undefined;
    if (header?.build !== BUILD || !Array.isArray(loaded?.entries)) {
      this.changed = true;
      return;
    }
    for (const entry of loaded.entries as unknown[]) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== "string" ||
        !/^sha256:[a-f0-9]{64}$/u.test(entry[0]) ||
        this.previous.has(entry[0]) ||
        entry[1] === null ||
        typeof entry[1] !== "object" ||
        Array.isArray(entry[1])
      ) {
        this.previous.clear();
        this.changed = true;
        return;
      }
      this.previous.set(entry[0], entry[1]);
    }
  }

  decode(
    file: string,
    bytes: string,
    parseAndValidate: (value?: unknown) => StoredConcept,
  ): StoredConcept {
    const key = sha256(JSON.stringify([file, sha256(bytes)]));
    if (this.previous.has(key)) {
      try {
        const value = parseAndValidate(structuredClone(this.previous.get(key)));
        this.current.set(key, this.previous.get(key));
        this.statistics.reused++;
        return value;
      } catch {
        // Invalid projected values must be reconstructed from the already-read canonical bytes.
      }
    }
    const value = parseAndValidate();
    this.statistics.decoded++;
    // Unknown YAML fields can contain cycles or non-JSON values. Preserve them through fresh
    // decoding instead of changing their representation to make them cacheable. Such a sidecar
    // adds no entry, so decoding it alone changes nothing to store.
    if (Object.keys(value).every((field) => fields.has(field))) {
      this.current.set(key, structuredClone(value));
      this.changed = true;
    }
    return value;
  }

  /** Each key binds a sidecar's path and bytes, so it determines its decoded value (ADR-0831). */
  snapshot(): KeyedPreparationProjection | null {
    if (!this.changed && this.current.size === this.previous.size) return null;
    return { header: { build: BUILD }, entries: [...this.current] };
  }
}
