# Hookline

Reliable webhook delivery. Your app publishes an event once; Hookline signs it, sends it to every
subscribed endpoint, and keeps trying through slow receivers, outages and its own crashes.

**Stack:** Node 24, TypeScript, Fastify, PostgreSQL, React 19, TanStack Query, Tailwind. Postgres is the only infrastructure.

New here? [GUIDE.md](GUIDE.md) explains the project in plain words, step by step.

## Run it

Needs Node 24. No Docker or database setup: development starts a real Postgres from `node_modules`.

```bash
npm install
npm run dev        # http://localhost:5173, API key is filled in
npm test           # unit tests, plus integration tests on real Postgres
npm run test:e2e   # browser tests in your installed Chrome: flows, layout, accessibility
```

With Docker: `BOOTSTRAP_API_KEY=<long random key> docker compose up`, then http://localhost:4000.

## Two-minute demo

1. Open **Chaos Lab** and create the demo receivers.
2. Set *Billing* to **Flaky** and *Email* to **Down**, then send 250 events.
3. Analytics is unaffected. Billing retries. Email's circuit opens, so its queue waits instead of burning retries.
4. Set both to **Healthy**. Within 15 seconds one test request succeeds, the circuit closes and the queue drains.
5. For the finale, `kill -9` the server mid-burst and start it again. Everything still arrives.

## How it works

```
 POST /v1/events                    ┌───────────── worker (any number) ─────────────┐
       │                            │  claim ──▶ sign ──▶ send ──▶ record outcome   │
       ▼                            └────▲──────────────────────────────┬───────────┘
 one transaction:                        │ row locks + lease            │ success / retry later / dead
 event + a delivery per endpoint ──▶  Postgres  ◀───────────────────────┘
                                         │ LISTEN/NOTIFY
                                         ▼
                                   SSE ──▶ React dashboard
```

| Problem | Approach | Code |
|---|---|---|
| Losing an event after accepting it | Event and deliveries commit together, before the `202` | `events.ts` |
| Client retries creating duplicates | `Idempotency-Key` with a unique constraint; a changed body gets `409` | `events.ts` |
| Two workers sending the same delivery | `FOR UPDATE SKIP LOCKED` on the endpoint row | `queue.ts` |
| A worker dying mid-request | Leases expire and the delivery is claimed again | `queue.ts` |
| A stalled worker overwriting newer state | Lock token used as a fencing token | `queue.ts` |
| One slow endpoint starving the rest | Per-endpoint concurrency limit and round-robin claiming | `queue.ts` |
| Hammering a receiver that is down | Circuit breaker with a single recovery probe | `queue.ts` |
| Synchronised retry storms | Exponential backoff with jitter; honours `Retry-After` | `retry.ts` |
| Customer URLs reaching internal services | Address checked at connect time (safe against DNS rebinding); no redirects | `ssrf.ts` |
| Letting strangers try it safely | Each visitor gets a private project for an hour; writes are refused unless listed, and event limits are spent atomically | `demo.ts` |
| Forged or replayed requests | HMAC signatures, [Standard Webhooks](https://www.standardwebhooks.com) format | `signature.ts` |

## Decisions and trade-offs

**Postgres as the queue, not Redis or Kafka.** The event and its queue entries must commit atomically. With a
separate broker that needs an outbox table and a relay, which is a Postgres queue plus more parts. The cost is a lower
throughput ceiling. I would move once claiming, not sending, became the bottleneck.

**At-least-once, not exactly-once.** If a worker dies after the receiver answers but before the result is saved,
nobody can know whether it arrived, so it is sent again. `webhook-id` is the same on every attempt so receivers can
deduplicate.

**No ordering guarantee.** Strict order would mean one failing event blocks every later one for that endpoint.

**Claiming uses two statements.** The first locks endpoints, the second counts requests in flight. In READ COMMITTED
each statement has its own snapshot, so the count sees what the last lock holder committed.

**SSE sends "changed", not data.** The dashboard refetches through the normal API. A lost message costs a moment of
staleness, never a wrong screen, and there is only one path that produces data.

## API

All routes need `Authorization: Bearer <key>`.

```bash
curl -X POST localhost:4000/v1/events \
  -H 'Authorization: Bearer hk_dev_local_only' -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: order-1042' \
  -d '{"type":"order.created","data":{"orderId":1042}}'
```

`GET /v1/events` · `GET /v1/events/:id` · `GET|POST /v1/endpoints` · `PATCH|DELETE /v1/endpoints/:id` ·
`GET /v1/deliveries` · `POST /v1/deliveries/:id/replay` · `POST /v1/deliveries/replay` · `GET /v1/stats` · `GET /v1/stream`

## Not built yet

- Users and roles: access is one API key per project, and there is no screen to manage keys.
- Rate limiting on ingest (only demos have limits), and clean-up of old events (partition `events` by month, drop old partitions).
- Signing secrets are stored as plain text; production should encrypt them with a KMS key. Verification already
  accepts several signatures, but there is no secret rotation endpoint.
