# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

This is a **single-context** repo — one `GLOSSARY.md` at the root, one `docs/adr/`.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root — the domain glossary.
- **`docs/adr/`** — read ADRs that touch the area you're about to work in.

## File structure

```
/
├── GLOSSARY.md          ← the domain glossary
├── docs/adr/            ← decisions, one number each
├── docs/followups/      ← plans, briefs, cross-repo requests
└── app/ components/ services/ hooks/ …
```

**`docs/adr/` holds decisions and nothing else.**
An ADR's implementation brief, a cross-repo request derived from it, or a task prompt goes in `docs/followups/`, so the directory answers one question — what was decided.

Numbering is sequential, one number per decision: scan `docs/adr/` for the highest number and increment.

A file belongs in `docs/adr/` only if the decision it records is hard to reverse, surprising without context, and the result of a genuine trade-off.
A plan, a request, a task prompt, or a status report is none of those — those go in `docs/followups/`.

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md`.
Use the glossary's term over any synonym its `_Avoid_` lines list.

If the concept you need isn't in the glossary yet, that's a signal — either you're inventing language the project doesn't use (reconsider) or there's a real gap (add the term in the format the file already uses).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts `docs/adr/0001-hub-data-layer-lazy-pagination.md` — but worth reopening because…_
