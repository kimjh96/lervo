// Naming every command's usage loads every command. The runtime build therefore puts the finished
// text in this module's place (`cli-usage-text.mjs`, ADR-1102), so no value here may depend on the
// host or the time it is read.
import { versionUsage } from "./version-command.js";
import { initUsage } from "./init-command.js";
import { upgradeUsage } from "./upgrade-command.js";
import { hostUsage } from "./host-command.js";
import { migrateUsage } from "./knowledge-migration-usage.js";
import { knowledgeUsage } from "./knowledge-usage.js";
import { applicationUsage } from "./application-command.js";
import { runUsage } from "./run-command.js";
import { researchUsage } from "./research-command.js";
import { deliberateUsage } from "./deliberate-command.js";
import { traceUsage } from "./trace-command.js";
import { searchUsage } from "./search-command.js";
import { stateUsage } from "./state-command.js";
import { doctorUsage } from "./doctor-command.js";
import { capabilityUsage } from "./capability-command.js";
import { environmentUsage } from "./environment-command.js";
import { eventContractUsage } from "./event-contract-command.js";
import { repositoryUsage } from "./repository-command.js";
import { projectUsage } from "./project-command.js";
import { terminalUsage } from "./terminal-command.js";
import { workstreamUsage } from "./workstream-command.js";
import { planUsage } from "./plan-command.js";
import { workUsage } from "./work-command-arguments.js";
import { modelUsage } from "./model-command.js";
import { workspaceUsage } from "./workspace-command.js";
import { workforceUsage } from "./workforce-command.js";
import { agentOrganizationUsage } from "./agent-organization-command.js";
import { roleUsage } from "./role-command.js";

/** The complete usage text; the relation web reads its command catalog from it (ADR-0562). */
export const cliUsage = `Usage:
${versionUsage}
${initUsage}
${upgradeUsage}
${hostUsage}
${migrateUsage}
${knowledgeUsage}
${applicationUsage}
${runUsage}
${researchUsage}
${deliberateUsage}
${traceUsage}
${searchUsage}
${stateUsage}
${doctorUsage}
${capabilityUsage}
${environmentUsage}
${eventContractUsage}
${repositoryUsage}
${projectUsage}
${terminalUsage}
${workstreamUsage}
${planUsage}
${workUsage}
${modelUsage}
${workspaceUsage}
${workforceUsage}
${agentOrganizationUsage}
${roleUsage}
`;
