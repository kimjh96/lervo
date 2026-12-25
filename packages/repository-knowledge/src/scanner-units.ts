import { supplementalEvidenceUnit, unit } from "./repository-source-units.js";
import { beginMemoizedSourceUnits } from "./source-unit-memo.js";
import { observedOnlySource } from "./scan-retention.js";
import type { RepositoryScanFingerprintRecorder } from "./scan-fingerprint.js";
import { readObservedSourceText } from "./scanner-file-source.js";
import type { RepositoryKnowledgeScanInput } from "./scanner-intake.js";
import {
  extractSkillContractUnitDescriptors,
  SKILL_CONTRACT_SOURCE_UNIT_ADAPTER,
  type SkillContractUnitDescriptor,
} from "./skill-contract-source-units.js";
import type { ReadableSource } from "./source-unit-cache-codec.js";
import type {
  RepositorySource,
  RepositorySourceUnit,
  RepositorySourceUnitIdentity,
  RepositorySupplementalSource,
} from "./types.js";

/**
 * How many sources extraction handles between turns it gives the event loop. A source whose text
 * the scan holds or a cache serves waits on no read, so without these turns the whole extraction
 * runs as one microtask chain: a retrieval deadline cannot fire, and the abort it would send is
 * not seen, until every source is extracted (27s of a 52s rejected query under load, pli_1466de3c).
 */
const SOURCES_BETWEEN_TIMER_TURNS = 32;

/** Resolves after pending timers and I/O callbacks have run. */
function timerTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** An included source whose text the scan holds, or reads where it needs it (ADR-0831). */
export type UnitSource = RepositorySource & { contentHash: string };

export function unitSource(source: RepositorySource): source is UnitSource {
  return (
    source.status === "included" &&
    source.contentHash !== null &&
    (source.content !== undefined || source.contentRetention === "deferred")
  );
}

/**
 * Where a scan gets the units of an ordinary source (ADR-0842): what a store kept for its bytes, or
 * else an extraction. The query preparation cache keeps unit identities only, so a scan that uses
 * it holds `RepositorySourceUnitIdentity` units; a scan without it holds whole units.
 */
export interface ScanUnitSupply<Unit extends RepositorySourceUnitIdentity> {
  /** Starts one scan attempt and returns how it extracts a source whose text it holds. */
  begin(scan: RepositoryKnowledgeScanInput): (source: ReadableSource) => Unit[];
  /** The units kept for a source whose text the scan did not hold, or null; reads no text. */
  stored(source: UnitSource): Unit[] | null;
}

/** Whole units, extracted again unless this process extracted the same bytes before. */
export const memoizedScanUnits: ScanUnitSupply<RepositorySourceUnit> = {
  begin: (scan) => beginMemoizedSourceUnits(scan.projectId, scan.sourceUnitFailureMode),
  stored: () => null,
};

/**
 * Extracts every unit of the included sources. Observed-only sources never reach here: their units
 * were computed before their text was released. A deferred source is served by the source-unit
 * cache when it holds the source's extraction; only otherwise is its text read, checked against
 * its hash, so the units always equal those of a full read. Every `SOURCES_BETWEEN_TIMER_TURNS`
 * sources it lets due timers run and then stops with the signal's reason once the scan was
 * abandoned.
 */
export async function extractScanUnits<Unit extends RepositorySourceUnitIdentity>(input: {
  scan: RepositoryKnowledgeScanInput;
  sources: readonly RepositorySource[];
  supplementalByPath: ReadonlyMap<string, RepositorySupplementalSource>;
  fingerprint: RepositoryScanFingerprintRecorder | undefined;
  supply: ScanUnitSupply<Unit>;
}): Promise<{ included: UnitSource[]; units: (Unit | RepositorySourceUnit)[] }> {
  const { scan, fingerprint } = input;
  const root = scan.repositoryRoot;
  const included = input.sources.filter(unitSource);
  const readable = async (source: UnitSource): Promise<ReadableSource> => {
    if (source.content !== undefined) return { ...source, content: source.content };
    const { contentRetention: _deferred, ...metadata } = source;
    const content = await (scan.fileReadCache?.text(root, source) ??
      readObservedSourceText(root, source));
    return { ...metadata, content };
  };
  const extractSourceUnits = input.supply.begin(scan);
  const skillDescriptors = await extractSkillContractUnitDescriptors({
    repositoryRoot: root,
    sources: included,
    readText: async (source) => (await readable(source)).content,
    budgetSkippedPaths: input.sources.filter(observedOnlySource).map((source) => source.path),
    ...(fingerprint === undefined
      ? {}
      : { onPackageHashed: fingerprint.skillPackage.bind(fingerprint) }),
  });
  const skillDescriptorByPath = new Map<string, SkillContractUnitDescriptor[]>();
  for (const descriptor of skillDescriptors) {
    const values = skillDescriptorByPath.get(descriptor.path) ?? [];
    values.push(descriptor);
    skillDescriptorByPath.set(descriptor.path, values);
  }
  const units: (Unit | RepositorySourceUnit)[] = [];
  for (const [index, source] of included.entries()) {
    if (index % SOURCES_BETWEEN_TIMER_TURNS === 0) {
      await timerTurn();
      scan.signal?.throwIfAborted();
    }
    const supplemental = input.supplementalByPath.get(source.path);
    const descriptors = skillDescriptorByPath.get(source.path) ?? [];
    const stored =
      supplemental === undefined && descriptors.length === 0 && source.content === undefined
        ? input.supply.stored(source)
        : null;
    if (stored !== null) {
      units.push(...stored);
      continue;
    }
    const held = await readable(source);
    if (supplemental !== undefined) {
      units.push(supplementalEvidenceUnit(scan.projectId, held, supplemental));
      continue;
    }
    units.push(...extractSourceUnits(held));
    for (const descriptor of descriptors)
      units.push(
        unit({
          projectId: scan.projectId,
          source: held,
          unitKind: "skill_contract",
          locator: descriptor.locator,
          startCharacter: 0,
          endCharacter: held.content.length,
          startByte: 0,
          endByte: held.byteCount,
          startLine: 1,
          endLine: held.content.split("\n").length,
          title: descriptor.title,
          adapter: SKILL_CONTRACT_SOURCE_UNIT_ADAPTER,
          versionBinding: "unit",
        }),
      );
  }
  return { included, units };
}
