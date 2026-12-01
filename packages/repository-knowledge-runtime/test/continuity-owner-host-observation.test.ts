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
      publication: "unavailable",
    },
    host as Parameters<typeof ownerHostObservation>[1],
  );
  expect(observation.hubFailureCode).toBe("hub_credential_absent");
});

it("reports a standalone owner's publication as configured or unavailable (ADR-0694)", () => {
  const derivation = {
    derivation: {
      status: "derived" as const,
      mode: "standalone" as const,
      source: "none" as const,
    },
    hubFailure: null,
    publication: "configured" as const,
  };
  const host = (publication?: object) =>
    ({
      config: { coordination: { mode: "standalone" }, ...(publication ? { publication } : {}) },
    }) as Parameters<typeof ownerHostObservation>[1];
  expect(ownerHostObservation(derivation, host({ remote: "origin" })).publication).toBe(
    "configured",
  );
  expect(ownerHostObservation(derivation, host()).publication).toBe("unavailable");
  expect(ownerHostObservation(null, null).publication).toBe("not_applicable");
});
