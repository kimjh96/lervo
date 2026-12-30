import type { VerificationResult, VerificationSuite } from "@lervo/schemas";
import type { ArtifactStore } from "@lervo/storage-contract";
import type { VerificationArtifactCoordinate } from "@lervo/verification-contract";

export {
  VerificationError,
  type VerificationArtifactCoordinate,
  type VerificationErrorCode,
} from "@lervo/verification-contract";

export interface RunVerificationSuiteInput {
  suite: VerificationSuite;
  repositoryRoot: string;
  repositoryRevision: string;
  captureRepositoryRevision: (repositoryRoot: string) => Promise<string>;
  artifactStore: ArtifactStore;
  signal?: AbortSignal;
}

export interface RunVerificationSuiteOptions {
  now?: () => Date;
  environment?: Readonly<Record<string, string | undefined>>;
  /** What the runner itself tells every command, whatever variables the command declares. */
  runnerVariables?: Readonly<Record<string, string>>;
  /** The call that starts a command's program, such as one that schedules it otherwise. */
  startedAs?: (program: VerificationProgram) => VerificationProgram;
}

/** A program and its arguments, as `spawn` takes them. */
export interface VerificationProgram {
  command: string;
  args: string[];
}

export interface RunVerificationSuiteResult {
  result: VerificationResult;
  resultArtifact: VerificationArtifactCoordinate;
}
