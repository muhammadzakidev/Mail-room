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

### Run Integration Tests
```bash
cd backend
DATABASE_URL=postgresql://mailroom:mailroom@localhost:5432/mailroom REDIS_URL=redis://localhost:6379 npm test
```

## API Examples (curl)

```bash
# 1. Create an account (returns API key once)
curl -X POST http://localhost:3000/v1/accounts \
  -H "Content-Type: application/json" \
  -d '{"name":"My App","dailyQuota":100}'

# 2. Send a transactional email (with Idempotency-Key)
curl -X POST http://localhost:3000/v1/emails \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-123" \
  -d '{"from":"hello@mailroom.test","to":"user@example.com","subject":"Hello","html":"<h1>Hi!</h1>"}'

# 3. Send a batch (up to 100 emails)
curl -X POST http://localhost:3000/v1/emails/batch \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '[{"from":"hello@mailroom.test","to":"a@example.com","subject":"Hi A","text":"Hello"}]'

# 4. Check email status & event timeline
curl http://localhost:3000/v1/emails/$EMAIL_ID \
  -H "Authorization: Bearer $API_KEY"

# 5. Cancel a scheduled email
curl -X POST http://localhost:3000/v1/emails/$EMAIL_ID/cancel \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" -d '{}'

# 6. Create a Handlebars template
curl -X POST http://localhost:3000/v1/templates \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"Welcome","subject":"Hi {{first_name}}","html":"<p>Welcome {{first_name}}!</p>"}'

# 7. Create an audience & upload a CSV
curl -X POST http://localhost:3000/v1/audiences \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"Newsletter"}'

curl -X POST http://localhost:3000/v1/audiences/$AUDIENCE_ID/imports \
  -H "Authorization: Bearer $API_KEY" \
  -F "file=@contacts.csv"

curl http://localhost:3000/v1/imports/$IMPORT_ID \
  -H "Authorization: Bearer $API_KEY"

# 8. Create & send a broadcast
curl -X POST http://localhost:3000/v1/broadcasts \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"audienceId":"'$AUDIENCE_ID'","templateId":"'$TEMPLATE_ID'","from":"news@mailroom.test"}'

curl -X POST http://localhost:3000/v1/broadcasts/$BROADCAST_ID/send \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" -d '{}'

curl http://localhost:3000/v1/broadcasts/$BROADCAST_ID \
  -H "Authorization: Bearer $API_KEY"

# 9. Register a webhook
curl -X POST http://localhost:3000/v1/webhooks \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"url":"http://webhook-sink:4000/webhook","eventTypes":["email.sent","email.bounced","email.opened","email.clicked"]}'
```

A full Postman collection is available at [docs/mailroom.postman_collection.json](docs/mailroom.postman_collection.json), and design decisions are documented in [docs/decisions.md](docs/decisions.md).

## Failure Drills

1. **Kill a worker mid-broadcast:**
   Start a broadcast, run `docker compose kill worker`, then `docker compose up -d worker`. The broadcast resumes from its saved cursor and completes with zero duplicate sends.
2. **SMTP down:**
   Run `docker compose stop mailpit`, send an email, watch retries with exponential backoff in `docker compose logs -f worker`, then run `docker compose start mailpit`. The email arrives once.
3. **Hard bounce:**
   Send an email to `someone@bounce.test`. The job fails once (`UnrecoverableError`, no retries), marks `bounced`, adds the address to `suppressions`, and future sends are rejected with `422`.
4. **Webhook endpoint down:**
   Set `WEBHOOK_SINK_FAIL=true` and run `docker compose up -d webhook-sink`. Trigger an email send (`attempts: 1, code: 500`), then set `WEBHOOK_SINK_FAIL=false` and restart `webhook-sink`. Retries succeed (`status: delivered, code: 200`).
5. **Redis restart:**
   Schedule an email 15–120 seconds ahead, run `docker compose restart redis`, and verify the email still sends on time (Redis AOF persistence).
6. **Scale out:**
   Run `docker compose up -d --scale worker=3`, send a broadcast, and observe `docker compose logs worker` showing jobs processed across `worker-1`, `worker-2`, and `worker-3`.
