import { expect, it } from "vitest";

import { ownerHostObservation } from "../src/continuity-owner-host-observation.js";

it("names a missing own Hub credential, never the refused probe of a borrowed token (ADR-0656)", () => {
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
    {
      derivation: { status: "derived", mode: "hub", source: "host_repository" },
      hubFailure: { failureCode: "token_file_unreadable", httpStatus: null },
      credentialAbsent: true,
    },
    host as Parameters<typeof ownerHostObservation>[1],
  );
  expect(observation.hubFailureCode).toBe("hub_credential_absent");
});

it("reports no publication for a host record that still carries the retired setting (ADR-0708)", () => {
  const derivation = {
    derivation: {
      status: "derived" as const,
      mode: "standalone" as const,
      source: "none" as const,
    },
    hubFailure: null,
  };
  const host = {
    config: { coordination: { mode: "standalone" }, publication: { remote: "origin" } },
  } as unknown as Parameters<typeof ownerHostObservation>[1];
  expect(ownerHostObservation(derivation, host)).toEqual({
    state: "standalone",
    hubFailureCode: null,
  });
});
