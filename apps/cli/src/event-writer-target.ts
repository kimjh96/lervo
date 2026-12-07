import { readableEventSchemaVersions } from "@lervo/event-contract";

/** The last version of a version list, as a literal type. */
type Newest<Versions extends readonly number[]> = Versions extends readonly [
  ...number[],
  infer Last extends number,
]
  ? Last
  : never;

/**
 * The writer version repository upgrades converge on: the newest version this release reads
 * (ADR-0759). The release that adds a schema's readers raises the target with them, as ADR-0693
 * did for 21, so no schema waits for a release that remembers to raise it, as 23 and 24 did under
 * a target bound to 22. Activation still waits until every configured reader reads the target
 * (ADR-0692), and every writer still checks the version its repository selected before it writes.
 * A leaf module, so a remedy can name it without loading the upgrade stages.
 */
export const TARGET_EVENT_SCHEMA_VERSION = readableEventSchemaVersions[
  readableEventSchemaVersions.length - 1
] as Newest<typeof readableEventSchemaVersions>;
