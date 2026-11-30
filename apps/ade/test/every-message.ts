import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Messages } from "../src/i18n/catalog";

const compiled = join(import.meta.dirname, "../src/i18n/generated/en");

/**
 * Every message of the interface: the start catalog and each lazily loaded view's. A test renders
 * a view without loading its chunk, so it gives the provider all of them.
 */
export const everyMessage: Messages = Object.assign(
  {},
  ...readdirSync(compiled).map(
    (name) => JSON.parse(readFileSync(join(compiled, name), "utf8")) as Messages,
  ),
);
