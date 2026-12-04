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
    { derivation: { status: "operator" } },
    host as Parameters<typeof ownerHostObservation>[1],
  );
  expect(observation).toMatchObject({ state: "operator", hubFailureCode: null });
});

it("reports no publication for a host record that still carries the retired setting (ADR-0708)", () => {
  const derivation = { derivation: { status: "derived" as const, mode: "standalone" as const } };
  const host = {
    config: { coordination: { mode: "standalone" }, publication: { remote: "origin" } },
  } as unknown as Parameters<typeof ownerHostObservation>[1];
  expect(ownerHostObservation(derivation, host)).toEqual({
    state: "standalone",
    hubFailureCode: null,
  });
});
