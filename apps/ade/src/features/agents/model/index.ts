/**
 * The agents feature's model surface. Other features' models import it here rather than through
 * the feature's index.ts, which also loads its views (ADE convention, "Features in the UI").
 */
export { refreshProjectAgents, showProjectAgents } from "./listing";
export { bindTeam, restoreTeams } from "./kept-teams";
export { bindProfile, closeProfile, listSettled, openProfile, teamShown } from "./store";
export { bindTeamChanges } from "./team-changes";
export {
  HIRE_PRODUCT_OWNER,
  PRODUCT_OWNER_ROLE,
  chosenParticipants,
  defaultParticipants,
  proposesProductOwner,
  managesAgents,
  takesParticipants,
  teamAgents,
} from "./decisions";
export { type MentionPart, mentionParts } from "./mentions";
export { useAgentStore } from "./store";
export { type AgentMarkDependencies, bindAgentMarks } from "./marks";
