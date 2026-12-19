# Architecture & Design Decisions

This document records the non-obvious technical choices made while building Mailroom, along with the trade-offs behind each one.

---

## Slice 1: Docker Foundations & Accounts

### 1. Multi-stage Dockerfile with a non-root user
- **Decision:** Split the `Dockerfile` into `deps` (install dependencies), `build` (compile TypeScript), and `runtime` (only production `node_modules` + compiled `dist/` + `drizzle/` migrations), running as the built-in `node` user (`USER node`).
- **Why:** Keeps the runtime image small and free of compilers/devDependencies, reduces attack surface, and ensures a compromised process inside the container does not run as `root`.
- **Single image, two entry points:** Both `api` (`node dist/server.js`) and `worker` (`node dist/worker.js`) share the exact same Docker image so shared types, Drizzle schema, and queue definitions are guaranteed to stay in sync.

### 2. Redis `maxmemory-policy noeviction` and AOF persistence
- **Decision:** Run Redis with `--appendonly yes` and `--maxmemory-policy noeviction`.
- **Why:**
  - **Why `noeviction`:** By default, Redis as a cache can evict keys (e.g., `allkeys-lru`) when memory fills up. BullMQ stores queue metadata, delayed jobs, and locks in Redis — if Redis silently evicts any BullMQ key, jobs vanish or queues corrupt. `noeviction` forces Redis to return an error instead of silently dropping queue state.
  - **Why AOF (`--appendonly yes`):** Scheduled emails live as delayed jobs in Redis. Without persistence, restarting Redis wipes every scheduled job. Append-Only File (AOF) logs every write command to disk (mounted on a named Docker volume) so scheduled jobs survive a Redis restart.

### 3. `depends_on` with `condition: service_healthy`
- **Decision:** `api` and `worker` depend on `postgres` (`pg_isready`) and `redis` (`redis-cli ping`) with `condition: service_healthy`.
- **Why:** A container being "started" does not mean Postgres or Redis is accepting connections yet. Health checks prevent crash-loops during startup and guarantee migrations run against a ready database.

### 4. API keys: prefix lookup + SHA-256 hash (shown once)
- **Decision:** API keys follow the format `<prefix>_<8-char-public-id>_<32-char-random-secret>` (e.g. `mr_live_a1b2c3d4_...`). We store only `prefix` (indexed) and `key_hash` (`SHA-256` hex digest) in Postgres, never the raw key. The raw key is returned **once** at creation.
- **Why:**
  - If the database is leaked, attackers cannot use hashed keys to send emails.
  - Indexing by `prefix` lets us do an `O(1)` DB lookup and then compare hashes in constant time (`crypto.timingSafeEqual`) to prevent timing attacks.
  - Why `SHA-256` instead of `bcrypt`? User passwords are low-entropy and need slow hashing (`bcrypt`/`argon2`). API keys have 192+ bits of cryptographic randomness (`crypto.randomBytes`), making brute-force infeasible; `SHA-256` keeps per-request auth latency sub-millisecond.

### 5. Worker `SIGTERM` graceful shutdown (up to 30s)
- **Decision:** Workers trap `SIGTERM` and `SIGINT`, stop accepting new jobs, wait for active work to finish (bounded by a 30-second timeout), then close Redis and Postgres connections cleanly.
- **Why:** During deploys or `docker compose stop`, Docker sends `SIGTERM` before `SIGKILL`. Finishing in-flight jobs avoids half-sent emails and stalled locks in BullMQ.

---

## Slice 2: Send API, BullMQ & Idempotency

### 6. Commit to Postgres first, then enqueue (never the reverse)
- **Decision:** `POST /v1/emails` inserts the row into Postgres and waits for it to commit before calling `sendQueue.add(...)`.
- **Why:** Workers are fast. If we enqueued before committing, a worker could pick up `{ emailId }`, query Postgres, and find no row yet.

### 7. Small job payloads (`{ emailId }` only)
- **Decision:** Jobs in the `send` queue only carry `{ emailId }`, not the HTML body or template.
- **Why:** Keeps Redis memory small and ensures the worker always reads the latest status from Postgres (e.g., if the email was cancelled before sending).

### 8. At-least-once delivery window (honest trade-off)
- **Decision:** The worker sends via SMTP, then updates `emails.status = 'sent'` in Postgres.
- **Why:** There is a tiny window between SMTP accepting the message and Postgres recording `sent`. If the worker crashes in that exact millisecond, BullMQ will retry the job and that single email could be sent twice. Because SMTP and Postgres cannot share a distributed transaction, real email providers accept this at-least-once window rather than risking silently lost emails.

### 9. Idempotency keys enforced by Postgres unique index
- **Decision:** `UNIQUE(account_id, idempotency_key)` on `emails`, plus deterministic BullMQ job IDs (`send-<emailId>`).
- **Why:** Even if a client retries the exact same request twice concurrently, Postgres guarantees only one row is created, and both calls return the same `{ id }`.
