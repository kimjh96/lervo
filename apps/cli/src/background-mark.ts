// The mark of a program Lervo runs behind a session (core link, "Turns the core starts"). Such a program
// may serve other agents too, so an app that ends an agent's provider leaves it, and what it started.
// The mark is in its environment, which what it starts inherits, so nobody guesses by name or path.

/** The environment value every such program carries. */
export const BACKGROUND_MARK = { LERVO_BACKGROUND: "1" } as const;
