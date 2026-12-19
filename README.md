# Mailroom

A simple, reliable transactional (Resend-style) and marketing (Mailchimp-style) email sending service built with **Node.js, TypeScript, Fastify, Postgres + Drizzle ORM, Redis + BullMQ, Mailpit, and Next.js**, running in Docker Compose.

## Architecture

![Architecture](docs/diagrams/architecture.png)

### Services
| Service | Port | Purpose |
|---|---|---|
| `api` | `3000` | Fastify REST API (`/v1/*`, `/t/*`, `/u/*`, `/health`, `/admin/queues`) |
| `worker` | — | BullMQ worker (`send`, `imports`, `broadcasts`, `events`, `webhooks`, `maintenance`) |
| `dashboard` | `3001` | Minimal Next.js dashboard (email log, broadcast stats, API keys) |
| `postgres` | `5432` | Primary database (Drizzle ORM) |
| `redis` | `6379` | Queues, delayed jobs, quotas, rate limits (AOF + `noeviction`) |
| `mailpit` | `8025` / `1025` | Local inbox UI & SMTP server |
| `webhook-sink` | `4000` | Test webhook receiver with HMAC verification & `FAIL=true` toggle |

## Quick Start

```bash
cp .env.example .env
docker compose up --build
```

- **API:** http://localhost:3000/health
- **Dashboard:** http://localhost:3001
- **Mailpit UI:** http://localhost:8025
- **Bull Board:** http://localhost:3000/admin/queues (`admin` / `admin`)
- **Webhook Sink:** http://localhost:4000/events

### Seed Data (2 accounts, 3 templates, 10,000 contacts)
```bash
docker compose exec api npm run db:seed
```



