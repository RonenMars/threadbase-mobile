# Threadbase Mobile

The language of the Threadbase mobile app, a thin client: it renders and drives state that lives on a **Streamer** and holds almost no authority of its own.
Use each term as defined here.
A citation is part of its definition, so a term that stops matching its citation is a bug in one of the two.

## Language

### Session and Conversation

**Session**:
A live agent process on a machine, addressable while it runs (`Session` in `types/api.ts`). It carries `status` and `ptyAttached`.
_Avoid_: Conversation

**Conversation**:
The JSONL transcript a **Session** left behind (`Conversation` in `types/api.ts`). It carries `messageCount`, `lastActivity` and `filePath`.
_Avoid_: Session

The two share `projectPath`, `projectId`, `branch`, `provider` and often a `sessionName`, which is why they get conflated.
A **Session** may have no **Conversation** yet, and most **Conversations** have no **Session** because the process is long gone.
In the **Hub**'s merged list both appear as rows under one sort contract: live sessions first regardless of conversation recency, then idle sessions, then conversations chronologically (`mergedClassicItems` in `app/index.tsx`).

**Managed session**:
A **Session** the **Streamer** spawned.

**External session**:
A **Session** the **Streamer** discovered but does not own (`ownership: 'external'`). The app treats it as read-only (favorite, rename and terminate, never input or takeover) and shows it to users as "External".
_Avoid_: Observed session

### Session state

A **Session** has two independent axes.
Neither is derived from the other, and neither is inferred from `completedAt`, which is stamped on both a real exit and a hold (`SessionLifecycle` in `types/api.ts`).

**Status**:
What the agent is doing right now: `running`, `waiting_input` or `idle`.

**Lifecycle**:
The fate of the process, orthogonal to **Status**: `attached`, `detached`, `orphaned`, `resumable`, `completed` or `failed`. Older servers omit it, so absence means unknown, never `attached`; when present it replaces inferring end-or-hold from `ptyAttached` plus `status`.

### Machines and places

**Streamer**:
The backend (repo `tb-streamer`), one per machine. It owns **Sessions**, transcripts and the PTY: mobile asks, the streamer decides.

**Server**:
A **Streamer** the user has paired, as modelled on the device: host, API key, health. It is the user-facing word for one streamer instance, and there can be several.

**Project**:
A checkout on the machine, identified by `projectPath` today and migrating to `projectId`, the stable backend identity. New code carries both and prefers `projectId` when present.

**Provider**:
The agent backing a **Session**: Claude Code or Codex (`constants/providers.ts`). Capabilities differ per provider, so each one is checked rather than assumed from Claude's behaviour.

**Hub**:
The home screen (`app/index.tsx`), with three layouts over the same data: **classic** is a flat merged list, **tree** is a directory hierarchy, **hub** groups by project. Pagination that works on the flat list fails on the grouped ones, which need the whole group to draw it; see [ADR 0001](./docs/adr/0001-hub-data-layer-lazy-pagination.md).

## Outside this glossary

Architecture decisions live in `docs/adr/`; plans, briefs and status reports live in `docs/followups/`.
A term missing from here is a signal: either it is not the project's language, or there is a real gap worth filling.
