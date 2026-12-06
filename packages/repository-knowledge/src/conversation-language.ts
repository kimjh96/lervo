/**
 * The languages Lervo can write its own words in, in a conversation with agents (ADR-0726): the
 * repository's `conversation.language`, set from the owner's rule for the conversation's language.
 * Unlike `publication.language`, which governs repository documents, it governs only the text Lervo
 * itself puts in front of an agent mid-conversation, such as the restored working state.
 */
export const supportedConversationLanguages = ["en", "ko"] as const;

export type ConversationLanguage = (typeof supportedConversationLanguages)[number];

export function isConversationLanguage(value: unknown): value is ConversationLanguage {
  return supportedConversationLanguages.includes(value as ConversationLanguage);
}
