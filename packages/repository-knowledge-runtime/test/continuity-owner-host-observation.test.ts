import { expect, it } from "vitest";

import { ownerHostObservation } from "../src/continuity-owner-host-observation.js";

it("records no Hub cause and names an operator file by its origin (ADR-0694)", () => {
  const host = {
    config: {
      coordination: {
        mode: "hub" as const,
        hub: {
          baseUrl: "https://hub.example/",
          bearerTokenFile: "/nodes/prj_this/secrets/hub-sync.token",
          destinationId: "hub:primary",
          hubIdentityHash: `sha256:${"a".repeat(64)}`,
        },
      },
    },
  };
  const observation = ownerHostObservation(
    { derivation: { status: "operator" }, publication: "not_applicable" },
    host as Parameters<typeof ownerHostObservation>[1],
  );
  expect(observation).toMatchObject({ state: "operator", hubFailureCode: null });
});

it("reports a standalone owner's publication as configured or unavailable (ADR-0694)", () => {
  const derivation = {
    derivation: { status: "derived" as const, mode: "standalone" as const },
    publication: "configured" as const,
  };
  const host = (publication?: object) =>
    ({
      config: { coordination: { mode: "standalone" }, ...(publication ? { publication } : {}) },
    }) as Parameters<typeof ownerHostObservation>[1];
  expect(ownerHostObservation(derivation, host({ remote: "origin" }))).toMatchObject({
    state: "standalone",
    hubFailureCode: null,
    publication: "configured",
  });
  expect(ownerHostObservation(derivation, host()).publication).toBe("unavailable");
  expect(ownerHostObservation(null, null).publication).toBe("not_applicable");
});
