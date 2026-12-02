// Whose step a blocked knowledge publication is: the publisher's, or the owner's when the forge
// refused the login, which Lervo cannot repair.
import type { KnowledgePublicationAttentionItemV1 } from "@lervo/application-contract";

export function knowledgePublicationStep(
  item: KnowledgePublicationAttentionItemV1,
  otherwise: string,
) {
  // A forge failure classed `auth` needs the owner's gh login.
  const login = /^gh \S+ exit \S+ auth$/u.test(item.detail ?? "");
  return {
    actor: "knowledge publisher",
    consequence: login ? "credentials" : null,
    waitingSince: item.firstObservedAt,
    recommendation: login
      ? "Log gh in with an account that can push and merge this repository"
      : otherwise,
    inspectCommand: "lervo knowledge convergence owner status",
  };
}
