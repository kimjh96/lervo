import * as schemas from "@lervo/schemas";
import type { EventType } from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import { eventPayloadAllowlists, eventPayloadSchemaName } from "../src/redaction.js";

/** Every property name a schema can accept at its top level, across its branches. */
function topLevelProperties(schema: unknown): Set<string> {
  const names = new Set<string>();
  const visit = (node: unknown) => {
    if (node === null || typeof node !== "object") return;
    const object = node as Record<string, unknown>;
    for (const name of Object.keys((object.properties as object | undefined) ?? {}))
      names.add(name);
    for (const key of ["anyOf", "oneOf", "allOf"])
      for (const branch of (object[key] as unknown[] | undefined) ?? []) visit(branch);
    visit(object.then);
    visit(object.else);
  };
  visit(schema);
  return names;
}

describe("event payload allowlists", () => {
  // pli_3c352860: `execution.stages.observed` defined `failureReason` but did not allow it, so
  // sanitizing dropped every failed hook's reason before it was stored.
  it("allow every field their payload schema defines", () => {
    const catalog = schemas as unknown as Record<string, unknown>;
    const missing: string[] = [];
    let checked = 0;
    for (const [type, allowed] of Object.entries(eventPayloadAllowlists)) {
      const name = eventPayloadSchemaName(type as EventType);
      if (name === undefined) continue;
      const schema = catalog[`${name}Schema`];
      expect(schema, `${name}Schema is exported`).toBeTypeOf("object");
      checked += 1;
      for (const property of topLevelProperties(schema))
        if (!(allowed as readonly string[]).includes(property)) missing.push(`${type} ${property}`);
    }
    expect(checked).toBeGreaterThan(100);
    expect(missing).toEqual([]);
  });
});
