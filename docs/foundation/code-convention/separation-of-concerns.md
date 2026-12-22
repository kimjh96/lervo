# Separation of concerns

Status: `active`
As of: 2026-12-09

This part of the [code convention](../code-convention.md) decides which layer owns a decision, an effect, a translation, or a representation. Each module has one cohesive responsibility and one primary reason to change. Behavior whose policy owners, failure meanings, data lifecycles, or external systems change independently lives apart.

| Layer         | Owns                                                                 | Never owns                                        |
| ------------- | -------------------------------------------------------------------- | ------------------------------------------------- |
| Entrypoint    | Parsing input, invoking behavior, translating results, exit status   | Validation, domain decisions, persistence         |
| Domain        | Invariants and decisions                                             | CLI, HTTP, filesystem, database, provider details |
| Orchestration | Sequencing domain behavior and ports                                 | Adapter policy, decisions hidden in callbacks     |
| Adapter       | One external boundary, translated into common contracts and failures | Another adapter's or the domain's policy          |
| Persistence   | Storage mechanics                                                    | Product policy                                    |
| Rendering     | Representation                                                       | Mutation, fetching, authorization                 |

## C1. Entrypoints and views compose; they do not decide

An entrypoint or view calls named operations and shows their results. The decision of what happens, and every call to an external system, belongs to a model or domain module behind a port.

- **Wrong:** in the ADE, `view/room.ts` decided who receives the owner's turn by calling `room.route`, `session.send`, and `room.join` itself (convention audit, ADE finding 4).
- **Right:** `72207d12e` moves the routing into `model/room-routing.ts`, which owns `routeTurn`; the view only renders its state. The same finding moved attachments (`ae7f02cc4`) and turn summaries (`1b42ea312`) into models, and `2b67cc2de` makes lint refuse a store created in a view, so the class cannot return.

## C2. Keep pure evaluation apart from effects

Code that computes a decision, a plan, or a rendering takes its inputs as values and returns values. Filesystem, network, process, clipboard, and store mutation live in a separate module that calls it. A dry run or plan path never becomes effectful through a shared helper.

- **Wrong:** `view/attachments.ts` mixed a zustand store, clipboard and file I/O, and the attachment limit calculation in one file, and knowledge migration rendered its plan in the same code that applied it.
- **Right:** `ae7f02cc4` keeps an input card's attachments in the model with the limit calculation pure, and the [convention audit](../../evidence/quality/repository-code-convention-audit.md) separated pure migration rendering and approval parsing from plan and apply mutation.

## C3. End provider-specific behavior at the provider adapter

Core and runtime code never branch on a provider's name. A variation between providers is a strategy that each adapter implements.

- **Wrong:** the knowledge compiler branched on provider names for CLI arguments, the response schema file, output and usage parsing, admission, and native failure detection.
- **Right:** `8c480c4fd` defines a no-capability invocation strategy in `adapter-contract`, which the Claude and Codex adapters implement; the compiler runs whichever strategy composition passes ([design patterns P2](design-patterns.md#p2-introduce-a-strategy-for-variants-that-exist-now-and-prove-it-changes-nothing)).

## C4. Keep one authoritative implementation of each invariant

An invariant or classification is decided in one place. Other modules call that place or read its table; adapters may translate it but not redefine it.

- **Wrong:** instruction surfaces were classified three times: a 31-branch path regex chain, a descriptor registry, and a separate normalization regex, each able to disagree with the others.
- **Right:** `ee6d90c61` reads instruction surfaces from one ordered table.

## C5. Carry failure meanings across every boundary

A layer translates a failure where it has enough context, and keeps distinct failures distinct. It never swallows a failure or turns it into an empty result.

- **Wrong:** `view/room.ts` hid a `room.route` failure with `.catch(() => null)`, so a turn whose mentions failed to route went to the lead without a word; turn summaries dropped a failed entry and asked the failing core again on every render.
- **Right:** `72207d12e` keeps the core's code as `unrouted` and shows it on the reply card, `1b42ea312` stops asking a failing core, and `3c76fe66e` carries the caught error as `cause` wherever a catch rethrows.
