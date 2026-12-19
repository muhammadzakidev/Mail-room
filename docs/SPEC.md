# Mailroom: a simple email sending service (Docker, Redis, queues)

Dec 11, 2026 · @Abbas Siddiqi

## Overview

You will build **Mailroom**, a small email sending service in the style of Resend and Mailchimp. Developers send email through a REST API using an API key. Marketers upload contact lists and send one broadcast to thousands of people at once.

Everything runs in Docker with one command. Redis backs the queues, the scheduled sends and the rate limits.

An email service lives or dies on three things: never sending an email twice, never losing one, and coping when the mail server is down. Those are the skills this project teaches.

No email leaves your machine. Mailpit acts as the inbox for every recipient, so sending to 10,000 fake addresses is safe.

## What this project covers

Your CRM and course platform were request/response apps: a user clicks, the server does the work, the page updates. Mailroom teaches the other half of backend work, which is the work that happens later, somewhere else, and sometimes fails.

| Area           | Familiar ground                            | What's new here                                                                                |
|----------------|--------------------------------------------|------------------------------------------------------------------------------------------------|
| Infrastructure | Running the app locally with `npm run dev` | Dockerfiles, multi-stage builds, Docker Compose, volumes, health checks, env config            |
| API design     | Session-based auth for your own frontend   | A public API: API keys, idempotency keys, versioned routes, `202 Accepted`                     |
| Data           | Postgres CRUD, relations, migrations       | Redis data types, TTLs, counters for quotas and rate limits                                    |
| Processing     | Doing work inside the API handler          | Producers and consumers, queues, workers, concurrency, fan-out                                 |
| Reliability    | Try/catch, error messages                  | Retries with backoff, duplicate-safe sends, permanent vs temporary failures, graceful shutdown |
| Time           | Timestamps on rows                         | Delayed jobs for scheduled sends, cancelling them, repeatable jobs                             |
| Integration    | Calling other people's APIs                | Running your own webhooks, with signatures and retries                                         |

## Scope

Mailroom has two halves. Build the transactional half (Resend-style) first and the marketing half (Mailchimp-style) on top of it.

### Transactional email (Resend-style)

| Feature               | What it does                                                                                                                                              |
|-----------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------|
| Accounts and API keys | Each account gets API keys. Store only a hash, and show the full key once when it's created                                                               |
| Send API              | `POST /v1/emails` takes from, to, subject, html/text or a template plus variables. It returns `202` with an email ID and sends in the background          |
| Idempotency           | An `Idempotency-Key` header makes retries from the client safe, so the same key never sends twice                                                         |
| Scheduled sends       | An optional `scheduled_at` delays the send. The email can be cancelled until it goes out                                                                  |
| Templates             | Stored templates with `{{variables}}`, rendered by the worker                                                                                             |
| Email log             | Each email records a status (`queued`, `sending`, `sent`, `failed`, `bounced`, cancelled) and a timeline of events                                        |
| Quotas                | A free plan allows 100 emails a day per account; the next request gets `429`                                                                              |
| Webhooks              | An account registers a URL and receives `email.sent`, `email.bounced`, `email.opened` and `email.clicked` events, signed with HMAC and retried on failure |

### Marketing email (Mailchimp-style)

| Feature                     | What it does                                                                                                  |
|-----------------------------|---------------------------------------------------------------------------------------------------------------|
| Audiences and contacts      | Named contact lists, with each contact marked subscribed or unsubscribed                                      |
| CSV import                  | Upload a CSV of up to 50,000 contacts. A background job imports it with progress and a report of invalid rows |
| Broadcasts                  | One email to a whole audience, sent now or scheduled. A job fans it out into one send per contact             |
| Tracking                    | An open pixel and click-redirect links record opens and clicks per email                                      |
| Unsubscribe and suppression | Every broadcast includes an unsubscribe link. Unsubscribed and hard-bounced addresses are never emailed again |
| Dashboard                   | A minimal Next.js page with the email log, broadcast stats (sent, opened, clicked) and API key management     |

**Bounce simulation:** Mailpit accepts everything, so treat any address at `bounce.test` as a hard bounce. The send fails permanently and the address is added to the suppression list.

**Out of scope:** real delivery to the internet, DNS/DKIM domain verification, billing, a drag-and-drop email editor.

## Tech stack and architecture

There is one codebase and one Docker image, with two entry points. `src/server.ts` runs the API and `src/worker.ts` runs the workers. The API validates, saves a row and enqueues a job, then answers within milliseconds. Workers do everything slow: rendering, sending, fan-out, imports and webhooks.

![Architecture: 7 Compose services](diagrams/architecture.png)

Redis is the only link between the API and the workers, so you can kill, restart or scale workers without touching the API.

| Layer     | Choice                                     | Why                                                                |
|-----------|--------------------------------------------|--------------------------------------------------------------------|
| Language  | TypeScript on Node.js LTS                  | Same as your previous projects                                     |
| API       | Fastify                                    | Fast, schema-based validation, good plugin set                     |
| Database  | Postgres + Drizzle ORM                     | Typed schema and migrations                                        |
| Queues    | BullMQ on Redis                            | Retries, backoff, delayed jobs, bulk adds and rate limits built in |
| Sending   | Nodemailer over SMTP, with Mailpit locally | Swap in Amazon SES or Postmark SMTP later by changing env vars     |
| Templates | Handlebars                                 | Simple `{{variable}}` rendering with escaping                      |
| CSV       | `csv-parse` in streaming mode              | Imports 50,000 rows without loading the file into memory           |
| Dashboard | Next.js                                    | Matches what you used for the CRM                                  |
| Logging   | pino                                       | JSON logs with job context                                         |
| Tests     | Vitest + Testcontainers                    | Tests run against real Postgres and Redis                          |

## Queues, jobs and data model

Every job must be safe to run twice. Workers crash, Redis restarts and BullMQ retries, so a rerun must never send the same email to the same person again.

### Rules for every job

1.  **Small payloads.** Put IDs in job data (`{ emailId }`), never whole objects. The worker loads fresh data from Postgres.

2.  **Idempotency.** Use deterministic job IDs (`send:{emailId}`, `bc:{broadcastId}:{contactId}`). Before sending, the worker checks that the email isn't already `sent`, and marks it `sent` right after SMTP accepts it.

3.  **At-least-once, honestly.** If a worker dies between SMTP accepting a message and the database update, that one email can go out twice. Real providers live with this. Explain the window in `docs/decisions.md` instead of pretending it doesn't exist.

4.  **Temporary vs permanent failures.** Throw on temporary errors (SMTP connection refused, 4xx replies) so BullMQ retries. Throw `UnrecoverableError` on permanent ones (5xx replies, `bounce.test`, a suppressed address).

5.  **Commit, then enqueue.** Enqueue only after the database transaction commits, so a worker never looks for a row that doesn't exist yet.

6.  **Resumable fan-out.** A broadcast job reads contacts 1,000 at a time (keyset pagination), adds send jobs with `addBulk`, and saves its cursor after each page. A restarted job continues where it stopped.

7.  **Typed jobs.** One TypeScript type per queue's payload, shared by the API and the worker.

### Queue settings

| Queue         | Concurrency per worker | Attempts | Notes                                                                                                                 |
|---------------|------------------------|----------|-----------------------------------------------------------------------------------------------------------------------|
| `send`        | 20                     | 5        | Exponential backoff from 2 s; queue limiter of 50 jobs/s to protect the SMTP server; delayed jobs for scheduled sends |
| `broadcasts`  | 2                      | 3        | Fans out to `send`; skips unsubscribed and suppressed contacts                                                        |
| `imports`     | 2                      | 2        | Streams the CSV; calls `job.updateProgress()` every 1,000 rows                                                        |
| `events`      | 5                      | 3        | Records opens and clicks, then queues the matching webhooks                                                           |
| `webhooks`    | 10                     | 8        | Backoff from 10 s up to about 20 minutes; any 2xx response counts as delivered                                        |
| `maintenance` | 1                      | 1        | Repeatable nightly job: rolls up broadcast stats and deletes events older than 30 days                                |

Cancelling a scheduled email removes its delayed job and sets the email's status to `cancelled`.

Per-account quotas use a Redis counter (`INCR quota:{accountId}:{date}` with a 48-hour TTL), checked by the API. BullMQ's per-group rate limiting is a paid Pro feature, so don't build on it.

### Tables

| Table                | Key columns                                                                                                        | Notes                                                                  |
|----------------------|--------------------------------------------------------------------------------------------------------------------|------------------------------------------------------------------------|
| `accounts`           | id, name, daily_quota                                                                                              | One row per customer                                                   |
| `api_keys`           | id, account_id, prefix, key_hash, last_used_at, revoked_at                                                         | Look keys up by prefix, then compare the hash                          |
| `templates`          | id, account_id, name, subject, html                                                                                | Handlebars source                                                      |
| `emails`             | id, account_id, broadcast_id, contact_id, from, to, subject, status, idempotency_key, scheduled_at, sent_at, error | Unique on (account_id, idempotency_key)                                |
| `email_events`       | id, email_id, type, metadata, created_at                                                                           | sent, bounced, opened, clicked, unsubscribed                           |
| `audiences`          | id, account_id, name                                                                                               | A contact list                                                         |
| `contacts`           | id, audience_id, email, first_name, status                                                                         | Unique on (audience_id, email)                                         |
| `imports`            | id, audience_id, status, progress, total_rows, invalid_rows, report_path                                           | What the dashboard polls during an import                              |
| `broadcasts`         | id, audience_id, template_id, status, scheduled_at, cursor, sent_count                                             | Status: draft, scheduled, sending, sent                                |
| `suppressions`       | account_id, email, reason                                                                                          | Unique on (account_id, email); reason is bounce, unsubscribe or manual |
| `webhooks`           | id, account_id, url, secret, event_types                                                                           | One per endpoint                                                       |
| `webhook_deliveries` | id, webhook_id, event_id, status, attempts, last_response_code                                                     | Delivery history the dashboard shows                                   |

## API endpoints

The public API lives under `/v1` and authenticates with `Authorization: Bearer <api key>`. Anything that starts background work returns `202 Accepted` with an ID the client can poll, so no handler ever waits on a job. Model the request and response shapes on Resend's API docs.

| Method         | Path                                          | Response                              | Side effect                                                                                      |
|----------------|-----------------------------------------------|---------------------------------------|--------------------------------------------------------------------------------------------------|
| POST           | `/v1/emails`                                  | 202 + `{ id }`                        | Saves the email, checks quota and suppressions, queues `send` (delayed if `scheduled_at` is set) |
| POST           | `/v1/emails/batch`                            | 202 + `[{ id }]`                      | Up to 100 emails in one request                                                                  |
| GET            | `/v1/emails/:id`                              | Email + status + events               | none                                                                                             |
| POST           | `/v1/emails/:id/cancel`                       | 200, or 409 if already sent           | Removes the delayed job                                                                          |
| POST/GET/PATCH | `/v1/templates`                               | Template CRUD                         | none                                                                                             |
| POST           | `/v1/audiences`, `/v1/audiences/:id/contacts` | 201                                   | none                                                                                             |
| POST           | `/v1/audiences/:id/imports`                   | 202 + `{ importId }`                  | Saves the CSV and queues `imports`                                                               |
| GET            | `/v1/imports/:id`                             | `{ status, progress, invalidRows }`   | none                                                                                             |
| POST           | `/v1/broadcasts`                              | 201 + draft broadcast                 | none                                                                                             |
| POST           | `/v1/broadcasts/:id/send`                     | 202                                   | Queues `broadcasts`, now or at `scheduled_at`                                                    |
| GET            | `/v1/broadcasts/:id`                          | Status + sent, opened, clicked counts | none                                                                                             |
| POST           | `/v1/webhooks`                                | 201 + signing secret                  | none                                                                                             |
| GET            | `/t/o/:token.gif`                             | 1x1 transparent GIF                   | Queues an `opened` event                                                                         |
| GET            | `/t/c/:token`                                 | 302 to the original link              | Queues a `clicked` event                                                                         |
| GET/POST       | `/u/:token`                                   | Unsubscribe page                      | Marks the contact unsubscribed and adds a suppression                                            |
| GET            | `/health`                                     | `{ api, postgres, redis }` status     | Used by Docker health checks                                                                     |
| GET            | `/admin/queues`                               | Bull Board dashboard                  | Protected by basic auth                                                                          |

Tracking and unsubscribe tokens are signed (HMAC), so nobody can forge an open, a click or an unsubscribe by guessing IDs. Add a Redis-backed rate limit of 100 requests per minute per API key with `@fastify/rate-limit`.

## Docker setup

A fresh clone plus `cp .env.example .env && docker compose up` must give a working system, with no other install steps.

### Compose services

| Service        | Image                         | Port                   | Notes                                                                                                         |
|----------------|-------------------------------|------------------------|---------------------------------------------------------------------------------------------------------------|
| `api`          | Built from your Dockerfile    | 3000                   | Runs migrations on start, then the Fastify server                                                             |
| `worker`       | Same image, different command | none                   | Must scale: `docker compose up --scale worker=3`                                                              |
| `dashboard`    | Built from `apps/dashboard`   | 3001                   | Next.js; talks only to the API                                                                                |
| `postgres`     | `postgres:16-alpine`          | 5432                   | Named volume for data; `pg_isready` health check                                                              |
| `redis`        | `redis:7-alpine`              | 6379                   | AOF persistence on, `maxmemory-policy noeviction` (BullMQ requires it); `redis-cli ping` health check         |
| `mailpit`      | `axllent/mailpit`             | 8025 (UI), 1025 (SMTP) | The inbox for every recipient                                                                                 |
| `webhook-sink` | Your own tiny Fastify app     | 4000                   | Verifies webhook signatures and logs events. A `FAIL=true` env var makes it return 500, for the failure drill |

### Requirements

- [ ] One multi-stage `Dockerfile` (deps, build, runtime) that produces a small image running as a non-root user

- [ ] `.dockerignore` excludes `node_modules`, `.git` and `.env`

- [ ] `depends_on` with `condition: service_healthy`, so the API never starts before Postgres and Redis are ready

- [ ] Uploaded CSVs live on a named volume mounted into both `api` and `worker`

- [ ] A `compose.override.yml` for development with source mounted and hot reload; the base file stays production-like

- [ ] Workers handle `SIGTERM`: they stop taking new jobs, finish the current one (up to 30 seconds), then close connections

- [ ] All config comes from environment variables, validated at startup (with Zod, for example)

## Build order

Build Mailroom in seven slices, in this order. Finish each slice with a demo of its gate, and start the next one only after that gate passes.

![Build order: 7 slices, one demo gate each](diagrams/build-order.png)

If something has to give, drop a stretch goal, never a failure drill.

## Acceptance criteria

The project is done when each of these passes in a live demo. The failure drills count most, because they show the system is reliable and not only working.

### Happy path

- [ ] `docker compose up` on a clean machine brings up all 7 services, and every health check is green

- [ ] `POST /v1/emails` answers `202` in under 100 ms, and the email shows up in Mailpit within 5 seconds

- [ ] Sending the same request twice with the same `Idempotency-Key` returns the same ID, and only one email arrives

- [ ] An email scheduled 2 minutes ahead arrives on time. Another scheduled email, cancelled first, never arrives

- [ ] A 10,000-row CSV imports with visible progress, and invalid rows are listed in a report

- [ ] A broadcast to that audience leaves 10,000 `emails` rows with status `sent`, and unsubscribed or suppressed contacts are skipped

- [ ] Opening an email in Mailpit records an open, and clicking a link records a click and redirects to the right URL

- [ ] The unsubscribe link works, and that contact is skipped by the next broadcast

- [ ] The webhook sink receives signed events, and the signature verifies

- [ ] On the free plan, email number 101 in a day gets `429`

### Failure drills

- [ ] **Kill a worker mid-broadcast** (`docker compose kill worker`). Restart it, and the broadcast finishes with no contact emailed twice.

- [ ] **SMTP down.** Stop Mailpit, send an email, and watch it retry with backoff. Start Mailpit and the email arrives exactly once.

- [ ] **Hard bounce.** Send to `someone@bounce.test`. The job fails once with no retries, the address lands in suppressions, and the next send to it is rejected.

- [ ] **Webhook endpoint down.** Run the sink with `FAIL=true`, trigger events, then turn it back on. The retried deliveries arrive, and `webhook_deliveries` shows each attempt.

- [ ] **Redis restart.** Restart Redis while an email is scheduled. It still goes out on time (AOF persistence).

- [ ] **Scale out.** With 3 workers, a broadcast's logs show sends spread across all 3 containers.

### Code quality

- [ ] Integration tests for each job handler run against real Postgres and Redis containers (Testcontainers, or a test compose file)

- [ ] Structured JSON logs (pino) that include `jobId`, `queue` and `attempt` on every job log line

- [ ] README with the architecture diagram, setup steps, a curl example for each endpoint, and a section on each failure drill

## Stretch goals

Pick these up only after every acceptance criterion passes.

- **Automations (Klaviyo-style flows):** A trigger such as "contact added to audience" starts a sequence: send welcome, wait 2 days, send tips email, wait 5 days, send offer. Build it from delayed jobs, and stop the flow if the contact unsubscribes.

- **Real delivery:** An Amazon SES (sandbox) or Postmark adapter behind the same send interface, chosen per environment.

- **Domain verification:** Generate SPF/DKIM DNS records for a sender domain and check them with DNS lookups.

- **Fair scheduling:** Stop one account's 50,000-email broadcast from delaying another account's password-reset email, for example with a priority for transactional sends or a separate queue.

- **Live progress:** Push import and broadcast progress to the dashboard over Server-Sent Events using BullMQ `QueueEvents`.

- **Metrics and CI:** `/metrics` for Prometheus (queue depth, send latency, failure rate), plus a GitHub Actions workflow that builds the image and runs the tests.

## Deliverables and review

### What to hand in

- A GitHub repo with a clean history: one PR per feature, each with a description and a screenshot or log excerpt as proof

- A Linear ticket for each vertical slice, from API endpoint to queue to worker to DB to test, moved across the board as you go

- The README described in the acceptance criteria, plus a `docs/decisions.md` with a short note on each non-obvious choice (for example "why `noeviction`", "why at-least-once" or "why keys are hashed")

- A seed script that creates 2 accounts, 3 templates and one audience of 10,000 contacts (about 1% unsubscribed and 1% at `bounce.test`)

- A Bruno or Postman collection covering every endpoint

### How reviews work

1.  **Daily:** Post a short async update covering what you finished, what's next and what's blocking you.

2.  **Each PR:** Get a code review before you merge, and expect comments on error handling and idempotency in particular.

3.  **End of each slice:** Give a 15-minute demo of that slice's gate (see the build order above).

4.  **Final:** Give a 30-minute demo of the full acceptance list, failure drills included, then walk through the code.

### Resources

- [Resend API reference](https://resend.com/docs/api-reference/introduction): copy its request and response shapes

- [BullMQ docs](https://docs.bullmq.io): read the Guide sections on queues, workers, retrying failed jobs, delayed jobs and rate limiting

- [Docker Compose docs](https://docs.docker.com/compose/)

- [Redis docs](https://redis.io/docs/): data types, expiration and persistence

- Bull Board (`@bull-board/fastify`) for the queue dashboard
