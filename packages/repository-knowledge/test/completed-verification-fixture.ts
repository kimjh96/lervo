import type { EventEnvelope, VerificationResult, VerificationSuite } from "@lervo/schemas";
import {
  calculateVerificationId,
  verificationCommandDigest,
  verificationResultBytes,
  verificationSha256,
  verificationSuiteHash,
} from "@lervo/verification-contract";

/** A passed verification of the `index`th revision, with its CAS bytes and completion event. */
export function completedVerification(index = 0): {
  suite: VerificationSuite;
  result: VerificationResult;
  bytes: Uint8Array;
  event: EventEnvelope;
} {
  const suite: VerificationSuite = {
    schemaVersion: 1,
    suiteId: "project.check",
    stopOnFailure: true,
    commands: [
      {
        commandId: "tests",
        executable: "node",
        arguments: ["--test"],
        cwd: ".",
        timeoutMs: 5_000,
        maxOutputBytes: 1024 * 1024,
        environmentVariableNames: [],
      },
    ],
  };
  const content: Omit<VerificationResult, "verificationId"> = {
    schemaVersion: 1,
    suiteId: suite.suiteId,
    suiteHash: verificationSuiteHash(suite),
    repositoryRevision: `sha256:${index.toString(16).padStart(64, "0")}`,
    startedAt: "2026-08-23T00:00:00.000Z",
    completedAt: "2026-08-23T00:00:01.000Z",
    status: "passed",
    commands: [
      {
        commandId: "tests",
        commandDigest: verificationCommandDigest(suite.commands[0]!),
        status: "passed",
        exitCode: 0,
        startedAt: "2026-08-23T00:00:00.000Z",
        completedAt: "2026-08-23T00:00:01.000Z",
        durationMs: 1_000,
        stdoutArtifact: {
          artifactId: `art_${verificationSha256(new Uint8Array()).slice("sha256:".length)}`,
          uri: `lervo-cas://sha256/${verificationSha256(new Uint8Array()).slice("sha256:".length)}`,
          contentHash: verificationSha256(new Uint8Array()),
          byteCount: 0,
        },
        stderrArtifact: {
          artifactId: `art_${verificationSha256(new Uint8Array()).slice("sha256:".length)}`,
          uri: `lervo-cas://sha256/${verificationSha256(new Uint8Array()).slice("sha256:".length)}`,
          contentHash: verificationSha256(new Uint8Array()),
          byteCount: 0,
        },
        failureCode: null,
      },
    ],
  };
  const result: VerificationResult = {
    ...content,
    verificationId: calculateVerificationId(content),
  };
  const bytes = verificationResultBytes(result);
  const resultContentHash = verificationSha256(bytes);
  const event = {
    seq: index + 1,
    previousHash: null,
    eventHash: `sha256:${"b".repeat(64)}`,
    type: "verification.completed",
    occurredAt: result.completedAt,
    payload: {
      verificationId: result.verificationId,
      suiteId: result.suiteId,
      suiteHash: result.suiteHash,
      repositoryRevision: result.repositoryRevision,
      status: result.status,
      resultArtifactId: `art_${resultContentHash.slice("sha256:".length)}`,
      resultContentHash,
      nonPassedCommandIds: [],
    },
  } as unknown as EventEnvelope;
  return { suite, result, bytes, event };
}
