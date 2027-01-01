import { resolve } from "node:path";

import base from "../ci-vitest.config.mjs";

const probe = resolve(import.meta.dirname, "probe.mjs");
export default { ...base, test: { ...base.test, setupFiles: [probe, ...base.test.setupFiles] } };
