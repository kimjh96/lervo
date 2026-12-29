import type { ConversationItem } from "@lervo/session-host-contract";

export type ExchangeNotice = Extract<ConversationItem, { kind: "lervo_notice" }>;

export type ExchangeParameters = ExchangeNotice["parameters"];

/** A count the core sent, or 0 when it sent none, so a plural never reads a missing value. */
export function sentCount(value: ExchangeParameters[string] | undefined): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

export const sentWords = (value: ExchangeParameters[string] | undefined): string =>
  String(value ?? "");
