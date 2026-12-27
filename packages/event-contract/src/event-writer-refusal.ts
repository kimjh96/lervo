import {
  agentActivityEventSchemaVersion,
  knowledgeConvergenceEventSchemaVersion,
  reportStorageEventSchemaVersion,
  supervisionEventSchemaVersion,
} from "./event-schema-versions.js";

/**
 * What a refused action says when its repository writes events below the version the action needs.
 * The versions and these sentences change together, so both stay in this contract.
 */
export const eventWriterTooOldMessages = {
  mandateInstallation: `Mandate installation requires reviewed event writer version ${supervisionEventSchemaVersion} activation.`,
  mandateRevocation: `Mandate revocation requires event writer version ${supervisionEventSchemaVersion}.`,
  preflightResolution: `Preflight resolution requires event writer version ${supervisionEventSchemaVersion}.`,
  reportActivation: `Report activation requires the current writer coordinate at version ${reportStorageEventSchemaVersion} or later.`,
  residentKnowledgeWorker: `The resident knowledge worker requires event writer version ${knowledgeConvergenceEventSchemaVersion}.`,
  rootAgentHeartbeat: `Root-agent heartbeat requires event writer schema v${agentActivityEventSchemaVersion} or later.`,
  stableManagedExecution: `Stable managed execution requires reviewed event writer version ${supervisionEventSchemaVersion}.`,
} as const;
