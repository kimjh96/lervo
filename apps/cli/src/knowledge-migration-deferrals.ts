import type { RepositoryLayoutMigrationPlan } from "@lervo/repository-knowledge";

import { documentRouteDeferralLines } from "./document-route-deferral-attention.js";
import { heldRegistryItemLines } from "./registry-hold-lines.js";
import type { CliIo } from "./types.js";

/** Later migration stages keep layout debt visible without turning a deferral into a gate. */
export function migrationDeferralOutput(
  io: CliIo,
  layout: RepositoryLayoutMigrationPlan | null,
  json: boolean,
): CliIo {
  const held = layout?.heldRegistryItems ?? [];
  if (layout === null || (layout.deferredDocumentCount === 0 && held.length === 0)) return io;
  return {
    ...io,
    stdout: (message) => {
      if (!json) {
        io.stdout(
          [
            ...(layout.deferredDocumentCount === 0
              ? []
              : [
                  `Deferred documents: ${layout.deferredDocumentCount}`,
                  ...documentRouteDeferralLines(layout.deferredDocuments, "  "),
                ]),
            ...heldRegistryItemLines(held, ""),
            message,
          ].join("\n"),
        );
        return;
      }
      const value = JSON.parse(message) as Record<string, unknown>;
      io.stdout(
        `${JSON.stringify(
          {
            ...value,
            coverage: {
              ...(typeof value.coverage === "object" ? value.coverage : {}),
              complete: false,
            },
            deferredDocuments: layout.deferredDocuments,
            deferredDocumentCount: layout.deferredDocumentCount,
            ...(held.length === 0 ? {} : { heldRegistryItems: held }),
          },
          null,
          2,
        )}\n`,
      );
    },
  };
}
