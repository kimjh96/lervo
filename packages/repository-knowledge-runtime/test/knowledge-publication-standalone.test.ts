import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import { expect, it } from "vitest";

import { CONVERGENCE_OWNER_HOST_PATH } from "../src/convergence-owner-host.js";
import { deriveConvergenceOwnerHost } from "../src/convergence-owner-host-derivation.js";
import { commit, knowledge, setup } from "./knowledge-publication-fixture.js";

it(
  "publishes from a configuration derivation wrote for a standalone owner (ADR-0694)",
  { timeout: 60_000 },
  async () => {
    const { root, publish } = await setup();
    // Replace the fixture's hand-written configuration with one derivation writes itself.
    await rm(resolve(root, CONVERGENCE_OWNER_HOST_PATH));
    const derived = await deriveConvergenceOwnerHost({
      root,
      candidates: [],
      probe: async () => null,
      publication: async () => ({
        remote: "origin",
        baseBranch: "main",
        branch: "lervo/knowledge-outputs",
        merge: "when_checks_pass",
        scope: "delegation",
      }),
      hostLabel: "mac",
      now: new Date(),
    });
    expect(derived).toMatchObject({
      derivation: { status: "derived", mode: "standalone" },
      publication: "configured",
    });
    await commit(root, "docs/runtime.md", "# Runtime\n\nOne.\n", knowledge);

    const outcome = await publish();
    expect(outcome.status).not.toBe("disabled");
    expect(outcome.status).not.toBe("not_owner");
    expect(outcome).toMatchObject({ status: "published" });
  },
);
