import {
  agentActivityEventSchemaVersion,
  agentMemoryEventSchemaVersion,
  coordinationEventSchemaVersion,
  knowledgeConvergenceEventSchemaVersion,
  knowledgeStoreWriteEventSchemaVersion,
  planLedgerEventSchemaVersion,
  reportStorageEventSchemaVersion,
  supervisionEventSchemaVersion,
  turnRulesCheckedEventSchemaVersion,
  workRecordEventSchemaVersion,
} from "./event-schema-versions.js";

/**
 * What a refused action says when its repository writes events below the version the action needs.
 * The versions and these sentences change together, so both stay in this contract.
 */
export const eventWriterTooOldMessages = {
  agentMemory: `Agent memory writes event schema ${agentMemoryEventSchemaVersion}, which this repository activates once every reader supports it (\`lervo upgrade\`).`,
  conversationNote: `A conversation note needs event schema ${coordinationEventSchemaVersion}.`,
  knowledgeStore: `The knowledge store writes event schema ${knowledgeStoreWriteEventSchemaVersion}, which this repository activates once every reader supports it (\`lervo upgrade\`).`,
  knowledgeStoreMigration: `The knowledge store writes event schema ${knowledgeStoreWriteEventSchemaVersion}, which this checkout has not activated; run \`lervo upgrade --apply\` first.`,
  mandateInstallation: `Mandate installation requires reviewed event writer version ${supervisionEventSchemaVersion} activation.`,
  mandateRevocation: `Mandate revocation requires event writer version ${supervisionEventSchemaVersion}.`,
  planLedger: `The plan ledger writes schema ${planLedgerEventSchemaVersion} events, which this repository activates once every reader supports them (\`lervo upgrade\`).`,
  preflightResolution: `Preflight resolution requires event writer version ${supervisionEventSchemaVersion}.`,
  reportActivation: `Report activation requires the current writer coordinate at version ${reportStorageEventSchemaVersion} or later.`,
  residentKnowledgeWorker: `The resident knowledge worker requires event writer version ${knowledgeConvergenceEventSchemaVersion}.`,
  rootAgentHeartbeat: `Root-agent heartbeat requires event writer schema v${agentActivityEventSchemaVersion} or later.`,
  stableManagedExecution: `Stable managed execution requires reviewed event writer version ${supervisionEventSchemaVersion}.`,
  turnRulesCheck: `A turn's rule check writes event schema ${turnRulesCheckedEventSchemaVersion}, which this repository activates once every reader supports it.`,
  workRecords: `Work records are schema ${workRecordEventSchemaVersion} events, which this repository activates once every reader supports them (\`lervo upgrade\`).`,
} as const;

/** What a knowledge write says when it is held because its checkout writes `writerVersion`. */
export function heldKnowledgeWriteMessage(writerVersion: number): string {
  return `Held, not in force: this project's knowledge is in the Lervo store, which takes event schema ${knowledgeStoreWriteEventSchemaVersion}, and this checkout writes schema ${writerVersion}. It applies after this checkout upgrades (lervo upgrade); nothing is lost.`;
}
