# Hearth — Cline/Codex Instructions

## Context

You are assisting on the Hearth project, a self-hosted household manager.

## Key References

- **Master directive:** `Hearth-Master-Directive.md` (do not commit — in .gitignore)
- **Agent roles:** `AGENTS.md`
- **Project state:** `PROJECT_STATE.md`
- **Architecture:** `docs/architecture.md`
- **Backlog:** `docs/tickets.md`

## Stack

- npm workspaces monorepo
- Node.js >= 22, TypeScript strict
- Fastify (API), React + Vite (frontend)
- PostgreSQL 16, Drizzle ORM, Zod
- Docker Compose for database

## Conventions

- Use `npm.cmd` / `npx.cmd` on Windows PowerShell
- No pnpm, Yarn, or competing lockfiles
- Mobile-first, warm neutral + sage accent design
- Household-scoped data with PostgreSQL foreign keys
- Client-generated UUIDs, idempotent operations
- Distinguish calendar dates from UTC instants
- Derive balances from signed movements, not cached columns

## Safety

- Never disable approvals or force push
- No secrets in reports, logs, or Git
- Use dedicated dev/test databases
- Bind dev ports to localhost only
- No push, publish, or merge
- No machine-wide setting changes

## Session Start Protocol

Before every session, read `AGENTS.md` and check `PROJECT_STATE.md` for open escalations under "Debugging and independent review" before making any changes.
