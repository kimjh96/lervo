/**
 * The one line between a rule and a decision that belongs to one piece of work (ADR-1013).
 * Every instruction that writes, checks, or reviews an owner rule carries this text, so
 * one of them cannot refuse what another was told to write.
 */
export const STANDING_ORDER_LINE =
  "What agents must do or avoid whenever some work comes up, a forbidden way of doing it too, is a rule, even about one screen. How one feature, screen, document, or piece of work looks or behaves, done once made so, is no rule, even said as an order: its record, spec, and code carry it.";
