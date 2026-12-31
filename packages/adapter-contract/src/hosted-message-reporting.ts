// What a stream decoder says of the agent messages it decoded, outside the conversation: which ended
// a model answer, and which the provider worded itself.
import type { HostedStreamDecoder } from "./hosted-conversation.js";

/**
 * A decoder that says which agent messages ended a model answer: the model stopped there, whether
 * its turn ended or a hook then held it and sent the agent on. The conversation showed each one
 * as its answer, so what is carried from the turn keeps them, with or without a name in them.
 */
export interface HostedAnswerEndReporting {
  /** The texts of the messages that ended an answer since the last call, oldest first. */
  takeAnswerEnds(): readonly string[];
}

/** Whether `decoder` says which messages ended a model answer. */
export function reportsAnswerEnds(
  decoder: HostedStreamDecoder,
): decoder is HostedStreamDecoder & HostedAnswerEndReporting {
  return typeof (decoder as Partial<HostedAnswerEndReporting>).takeAnswerEnds === "function";
}

/**
 * A decoder that says which agent messages its provider worded itself. The conversation shows them,
 * since one may be all the agent said to the person, but their wording is not the agent's: none is
 * the message a turn ended with, and none is carried to another agent as the agent's words.
 */
export interface HostedRetoldReporting {
  /** The texts of the messages the provider worded since the last call, oldest first. */
  takeRetold(): readonly string[];
}

/** Whether `decoder` says which messages its provider worded. */
export function reportsRetold(
  decoder: HostedStreamDecoder,
): decoder is HostedStreamDecoder & HostedRetoldReporting {
  return typeof (decoder as Partial<HostedRetoldReporting>).takeRetold === "function";
}
