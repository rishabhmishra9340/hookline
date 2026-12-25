# Hookline guide

What this project is and how to use it. The [README](README.md) has the technical design.

- [What it is](#what-it-is)
- [Words to know](#words-to-know)
- [Start and stop](#start-and-stop)
- [Try it in 5 minutes](#try-it-in-5-minutes)
- [What each page does](#what-each-page-does)
- [Connect your own app](#connect-your-own-app)
- [Put it online](#put-it-online)
- [How it works inside](#how-it-works-inside)
- [Where the code is](#where-the-code-is)
- [Tests](#tests)
- [If something goes wrong](#if-something-goes-wrong)

## What it is

When you pay for a pizza online, the payment company must tell the pizza shop "payment received". That automatic
message from one system to another is a **webhook**. If the shop's system is down at that moment, the message is lost:
you paid, but no pizza comes.

Hookline is a reliable courier for those messages. Your app hands over an event once. Hookline saves it, signs it,
sends it to everyone who asked for it, and keeps trying until it arrives.

Companies such as Svix and Hookdeck sell this as a product. This is my own version, built to learn how reliable
systems work.

## Words to know

| Word | Meaning |
|---|---|
| Event | Something that happened, such as `order.created` |
| Endpoint | A URL that wants to receive events |
| Delivery | One event going to one endpoint. One event with 3 endpoints makes 3 deliveries |
| Attempt | One try at sending a delivery |
| Retry | Trying again after a failure, waiting longer each time |
| Circuit breaker | After 5 failures in a row, stop sending to that endpoint, then test it with one request |
| Dead letter | A delivery that used up every attempt. It is kept so you can replay it |
| Signature | Proof that a message really came from Hookline and was not changed |
| Idempotency key | A label that makes it safe to send the same event twice: only one is created |

## Start and stop

You need Node 24. You do not need Docker or a database; one starts by itself.

```bash
cd ~/Documents/hookline
nvm use 24
npm install        # first time only
npm run dev
```

Open http://localhost:5173 and click **Sign in**. The key, `hk_dev_local_only`, is already filled in.

Press `Ctrl+C` in the terminal to stop. Your data stays in the `.data` folder. To start again with an empty
database, stop the app and delete `.data`.

## Try it in 5 minutes

1. Open **Chaos Lab** and click **Create receivers**. You get three pretend services.
2. Click **Send 50 events**. The lines move and each service accepts 50.
3. Set **Billing** to **Flaky** and **Email** to **Down**, then click **Send 250 events**.
   - Billing fails about half the time, so its deliveries are retried.
   - Email's line turns red and shows **Circuit open**. Its deliveries wait safely.
   - Analytics carries on as normal. One broken service does not affect the others.
4. Set both back to **Healthy**. Within about 15 seconds Hookline tests Email, sees it is back, and empties the queue.
5. If the menu shows a number beside **Dead letters**, open that page and click an event to see every attempt.
6. Go back to **Dead letters** and click **Replay all**. They are delivered now that Billing is healthy.

## What each page does

| Page | Use it to |
|---|---|
| Overview | See success rate, speed, queue size and endpoint health |
| Events | Find an event and see its payload and every attempt |
| Endpoints | Add, disable or delete the URLs that receive events |
| Dead letters | See what failed for good, and replay it |
| Chaos Lab | Break pretend services on purpose and watch the recovery |

## Connect your own app

This uses the small app in [examples/receiver.mjs](examples/receiver.mjs).

**1. Start Hookline and allow your local app.** Hookline refuses private addresses such as `localhost`, because
otherwise a user could make the server call internal systems. This setting makes one exception:

```bash
PRIVATE_TARGET_ALLOWLIST=localhost:3000 npm run dev
```

**2. Add the endpoint.** On the **Endpoints** page click **Add endpoint**. Enter any name and the URL
`http://localhost:3000`. Copy the signing secret; it is shown only once.

**3. Start the receiver** in a second terminal, with your secret:

```bash
WEBHOOK_SECRET='whsec_...' node examples/receiver.mjs
```

**4. Send an event** from a third terminal:

```bash
curl -X POST http://localhost:4000/v1/events \
  -H 'Authorization: Bearer hk_dev_local_only' \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: order-1042' \
  -d '{"type":"order.created","data":{"orderId":1042,"total":499}}'
```

The receiver prints `Received order.created { total: 499, orderId: 1042 }`.

**5. Two things to try**

- Run the same `curl` again. The answer says `"duplicate":true` and nothing is sent twice.
- Stop the receiver, send an event with a different `Idempotency-Key`, then start the receiver within a few seconds.
  The event still arrives.

A receiver must do three things: check the signature, ignore an event `id` it has already handled, and answer with a
2xx status.

## Put it online

Hookline runs on **Render** (the app) and **Neon** (the database), both on free plans. Vercel does not fit: it runs
short-lived functions, and Hookline needs a process that is always there to send deliveries.

**1. Put the code on GitHub.** Create an empty repository on your personal account, then:

```bash
git add .
git commit -m "Hookline: reliable webhook delivery platform"
git branch -M main
git remote add origin https://github.com/YOUR_NAME/hookline.git
git push -u origin main
```

**2. Create the database.** Sign up at [neon.com](https://neon.com) and create a project. Open **Connect**, turn
**connection pooling off**, and copy the connection string. The host must not contain `-pooler`: live updates use
`LISTEN/NOTIFY`, which does not work through the pooler.

**3. Create the app.** Sign up at [render.com](https://render.com) with GitHub. Choose **New**, then **Blueprint**, and
pick the repository. Render reads `render.yaml` and asks for `DATABASE_URL`: paste the Neon string. Then deploy.

**4. Try it.** Open your `https://....onrender.com` address and click **Try the demo**. This is the link to share: it needs
no key, and each visitor gets a private copy for an hour.

**5. Get your own key.** In the Render service open **Environment** and reveal `BOOTSTRAP_API_KEY`. Open your
`https://....onrender.com` address and sign in with it.

**Good to know**

- The free app sleeps after 15 minutes without visitors, and the next visit takes about a minute. Open it a few
  minutes before a demo.
- Don't use an "uptime" service to keep it awake, and close the dashboard when you finish. Both use up Neon's free
  compute hours.
- Every push to `main` deploys again.
- **Do not publish the key.** Anyone who has it can add endpoints, delete data, and make your server send requests to
  other websites. To cut someone off, replace `BOOTSTRAP_API_KEY` **and** delete the old row from `api_keys` in Neon.
  A new key starts a new, empty project.

## How it works inside

1. Your app calls `POST /v1/events`.
2. Hookline saves the event and one delivery per endpoint **in a single database transaction**, then answers `202`.
   From here nothing can be lost.
3. A worker claims waiting deliveries. Row locks stop two workers taking the same one.
4. The worker signs the message and sends it.
5. The result is saved:
   - **Success:** done.
   - **Failure:** try again later, waiting longer each time.
   - **No attempts left:** it becomes a dead letter.
6. If a worker crashes halfway, its claim expires after 25 seconds and the delivery is picked up again.
7. The dashboard is told that something changed and refreshes itself.

## Where the code is

Read them in this order.

| File | What it does |
|---|---|
| `server/migrations/001_init.sql` | The database tables |
| `server/src/events.ts` | Accepting and saving an event |
| `server/src/queue.ts` | **The heart:** claiming, leases, results, circuit breaker |
| `server/src/worker.ts` | The loop that sends deliveries |
| `server/src/retry.ts` | How long to wait before trying again |
| `server/src/signature.ts` | Signing and checking messages |
| `server/src/ssrf.ts` | Blocking private addresses |
| `server/src/demo.ts` | Private one-hour demos and their limits |
| `server/src/realtime.ts` | Live updates for the dashboard |
| `web/src/pages/` | One file per page |

## Tests

```bash
npm test             # server tests on a real Postgres
npm run test:e2e     # browser tests; needs Google Chrome installed
npm run typecheck
```

They use their own databases, so your data is not touched.

## If something goes wrong

| Problem | Fix |
|---|---|
| `EADDRINUSE`, or port 4000 is busy | Hookline is already running. Stop it with `Ctrl+C` in its terminal. If you can't find it, `lsof -iTCP:4000 -sTCP:LISTEN` shows its process |
| Strange syntax or version errors | Run `nvm use 24`, then `node -v` |
| "Missing or invalid API key" | Use `hk_dev_local_only` |
| "URL points to a private network address" | Start with `PRIVATE_TARGET_ALLOWLIST`, as in step 1 above |
| The receiver prints "bad signature" | `WEBHOOK_SECRET` is not the secret for that endpoint. Add the endpoint again to get a new one |
| The page says "Reconnecting" | The server is not running. Start it with `npm run dev` |
