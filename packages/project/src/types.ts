import type { ProjectManifest } from "@lervo/schemas";

export type InitDirectoryOperation =
  | { kind: "directory"; path: string; action: "create" | "unchanged" }
  | { kind: "directory"; path: string; action: "conflict"; reason: string };

export type InitFileOperation =
  | { kind: "file"; path: string; action: "create"; content: string }
  | { kind: "file"; path: string; action: "unchanged"; expectedContentHash: string }
  | { kind: "file"; path: string; action: "conflict"; reason: string };

export type InitOperation = InitDirectoryOperation | InitFileOperation;

export interface InitPlan {
  schemaVersion: 1;
  root: string;
  status: "ready" | "blocked";
  projectManifest: ProjectManifest | null;
  operations: InitOperation[];
}

export interface InitApplyResult {
  projectManifest: ProjectManifest;
  created: string[];
  unchanged: string[];
}

export interface CreateInitPlanOptions {
  root: string;
  name?: string;
  now?: Date;
  projectId?: string;
}

export type ProjectErrorCode =
  | "contract_invalid"
  | "document_layout_conflict"
  | "init_conflict"
  | "invalid_yaml"
  | "not_initialized"
  | "plan_stale"
  | "unsafe_path";

/**
 * ADR-0820: whether each failure follows from the repository's bytes, so it repeats on every attempt
 * at the same snapshot. `lervo upgrade` rewrites the manifest briefly (ADR-0485), and a stale plan
 * clears once it is planned again.
 */
const CONTENT_BOUND_FAILURES: Readonly<Record<ProjectErrorCode, boolean>> = {
  contract_invalid: true,
  document_layout_conflict: true,
  init_conflict: true,
  invalid_yaml: true,
  not_initialized: false,
  plan_stale: false,
  unsafe_path: true,
};

export class LervoProjectError extends Error {
  /** ADR-0820: retrying at the same snapshot repeats this failure. */
  readonly contentBound: boolean;

  constructor(
    readonly code: ProjectErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "LervoProjectError";
    this.contentBound = CONTENT_BOUND_FAILURES[code];
  }
}

export { LervoProjectError as LervoInitError };
