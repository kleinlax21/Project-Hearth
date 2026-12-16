# Hearth

A self-hosted household manager designed for one-handed use on a Galaxy phone. Reduces data entry and surfaces what needs attention.

## Quick Start

### Prerequisites

- Node.js >= 22
- Docker >= 29 (with Compose)

### Setup

For a fresh local install, generate two separate passwords and keep them in a
local password manager. Use the same values in later shells. For existing Docker
volumes, use their current credentials. Changing an environment variable does
not rotate a password in an existing database.

In PowerShell, run the following in the repository root. Use this same shell
for the commands below. Keep credentials out of version control.

```powershell
# Generate once for new volumes, or supply your saved values in later sessions
$env:HEARTH_LOCAL_DEV_DB_SECRET = node -p "require('node:crypto').randomBytes(32).toString('hex')"
$env:HEARTH_LOCAL_TEST_DB_SECRET = node -p "require('node:crypto').randomBytes(32).toString('hex')"
$env:DATABASE_URL = "postgresql://hearth:$($env:HEARTH_LOCAL_DEV_DB_SECRET)@127.0.0.1:5432/hearth_dev"
$env:DATABASE_TEST_URL = "postgresql://hearth:$($env:HEARTH_LOCAL_TEST_DB_SECRET)@127.0.0.1:5433/hearth_test"
```

```powershell
# Start the database
npm run docker:up

# Install dependencies
npm install

# Run migrations
npm run db:migrate

# Seed development data
npm run db:seed
```

### Development

```powershell
# Start both API and frontend
npm run dev
```

- API: http://localhost:3000
- API Health: http://localhost:3000/health
- Frontend: http://localhost:5173

### Production Build

```powershell
npm run build
```

### Testing

```powershell
npm run test
```

### Shutdown

```powershell
npm run docker:down
```

## Project Structure

```
hearth/
├── apps/
│   ├── api/          # Fastify backend
│   └── web/          # React + Vite frontend (PWA)
├── packages/
│   ├── db/           # Drizzle schema & migrations
│   └── shared/       # Shared types & Zod schemas
├── docs/
│   ├── architecture.md
│   └── tickets.md
├── docker-compose.yml
├── AGENTS.md
├── PROJECT_STATE.md
└── package.json
```

## Architecture

See [docs/architecture.md](./docs/architecture.md) for detailed architecture decisions and schema.

## Agent Roles

See [AGENTS.md](./AGENTS.md) for sequential agent role definitions.

## Backlog

See [docs/tickets.md](./docs/tickets.md) for the prioritized ticket backlog.
