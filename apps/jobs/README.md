# Marble Jobs

Cloudflare Worker for background jobs that should not run in the API or CMS
request path. It currently owns webhook event fan-out, webhook delivery
attempts, customer webhook failure notifications, publishing scheduled posts,
dead-letter queue handling, and scheduled cleanup.

## Queues

The worker consumes two primary queues:

- `marble-events`: receives persisted `workspaceEvent` IDs and fans them out to
  matching webhook endpoints.
- `marble-webhook-deliveries`: receives `webhookDelivery` IDs and performs the
  outbound HTTP POST.

Both queues, and `marble-tasks`, send failed messages to the `marble-dlq`
dead-letter queue, configured in `cloudflare.config.ts`.

## Event Flow

1. API or CMS creates a `workspaceEvent` (in the same transaction as the change
   it describes, for the API's writes).
2. After the commit, the event ID is sent to `marble-events` and the row is
   stamped `enqueuedAt`. A cron every five minutes re-sends events that are
   still unstamped after a minute (see "Outbox sweep" below).
3. The jobs worker loads the event and finds matching webhook endpoints.
4. For each endpoint, the worker upserts a `webhookDelivery` row and enqueues
   the delivery ID to `marble-webhook-deliveries`.
5. The delivery consumer atomically claims pending/retrying deliveries before
   sending, signs the payload, stores a `webhookDeliveryAttempt`, and marks the
   delivery as `success`, `retrying`, or `failed`.

Fan-out is idempotent through the unique `(eventId, webhookEndpointId)` delivery
constraint. If an event message is retried after a partial fan-out, existing
delivery rows are reused instead of duplicated.

## Scheduled publishing

The `* * * * *` cron calls `publishDuePosts` from `@marble/api`. It flips each
due post from `scheduled` to `published` in its own transaction, together with a
`post_published` event (actor and source `system`). `FOR UPDATE SKIP LOCKED` and
the status guard make overlapping and retried runs safe. After the commits it
clears the API read cache for each affected workspace, then sends the events, so
a site that rebuilds on the webhook never reads a list without the post.

A run publishes at most 100 posts and the next run takes the rest. A post that
fails is logged and skipped so it can't block others, and any post more than
five minutes overdue logs an error.

## Outbox sweep

The `*/5 * * * *` cron calls `sweepEvents` from `@marble/api`: it re-sends
workspace events that were committed but never reached the queue (the send
failed, or the Worker was recycled before it ran) and have not been processed.
Delivery is therefore at-least-once; the fan-out is idempotent. The hourly cron
keeps running cleanup. A separate minute cron processes customer webhook
failure notifications. All expressions live in `src/crons.ts`.

Queue batches are dispatched on the per-mode queue names, which
`cloudflare.config.ts` provides as `QUEUE_EVENTS`, `QUEUE_WEBHOOK_DELIVERIES`,
`QUEUE_TASKS` and `QUEUE_DLQ` (staging and dev queues carry a `-staging` or
`-dev` suffix).

## Webhook Delivery Behavior

Outbound webhook requests include:

- `x-marble-event`
- `x-marble-event-id`
- `x-marble-delivery-id`
- `x-marble-timestamp`
- `x-marble-signature`

The signature is the customer-facing verification primitive. The event,
delivery, and timestamp headers are included for receiver routing, replay
protection, and debugging.

Deliveries use a 15 second fetch timeout. Network errors, timeouts, and non-2xx
responses are recorded as attempts. After a failed attempt, `getWebhookRetryAt`
in `src/lib/webhook-retry.ts` picks the next attempt time. The consumer stores
it in `nextRetryAt` and retries the queue message with that delay. When the
delivery reaches `maxAttempts`, it is marked `failed` instead.

The retry schedule is a table in `src/lib/webhook-retry.ts`: 10 retries one
minute apart, then 24 retries one hour apart. `WEBHOOK_MAX_ATTEMPTS` (35) is the
table length plus the first attempt. The events consumer sets `maxAttempts`
when it creates a delivery. Test deliveries get `WEBHOOK_TEST_MAX_ATTEMPTS` (3),
because failed tests never count toward endpoint health. Each scheduled delay
gets positive jitter of 1 second up to 20% of the delay, capped at 30 seconds,
so a retry never runs before its scheduled time. The webhook-deliveries queue
consumer allows `WEBHOOK_DELIVERY_QUEUE_MAX_RETRIES` (50) queue retries: one
for each scheduled retry, plus 16 for retries after internal errors.

Rate-limited deliveries (`429`) honor `Retry-After` delay seconds or HTTP dates
up to seven days ahead. Longer waits are treated as invalid so a receiver
cannot keep deliveries queued indefinitely. Without a valid header, retries
use exponential backoff starting at 60 seconds, with positive jitter and a
one-hour cap. `503` responses also honor a valid `Retry-After`. Without one,
they follow the retry schedule like any other failure.

Internal errors, such as a failed database write or signing step, call
`message.retry()` with no delay, so the queue's 60-second `retryDelay` applies.
They do not count toward endpoint health.

Each delivery stores its next attempt time in `nextRetryAt`, so duplicate queue
messages cannot send early. Deadlines longer than the queue's 24-hour delay
limit are processed in delayed chunks, preserving the accepted deadline.
Waiting messages are re-enqueued before acknowledgment and do not consume HTTP
attempts or the queue retry budget. A receiver's cooldown can therefore extend
past the normal retry window; an absolute delivery expiry is a separate policy.

Each event/endpoint pair has one `webhookDelivery` row. Retries update its
status, attempt count, and latest outcome. Individual HTTP results remain in
`webhookDeliveryAttempt` for diagnostics; the dashboard lists deliveries and
shows only the latest attempt's response or error when a row is expanded.

## Webhook Failure Notifications

`recordWebhookEndpointOutcome` updates an endpoint's failure incident in the
same transaction as its completed delivery outcome. Only owned outbound
requests count: internal queue/database errors and quota blocks do not count
against the customer endpoint. Network failures, timeouts, and non-2xx
responses do count. Failed manual tests are excluded; successful tests can
clear an incident without automatically re-enabling a disabled endpoint.

The policy in `src/lib/webhook-health.ts` is:

- Warn after at least 10 consecutive failed outbound requests and at least
  one hour since the incident's first failure. Counts are shared across
  deliveries, including retries. One delivery reaches 10 failures within its
  first ten minutes of retries, so the one-hour minimum keeps a single short
  outage from sending the warning.
- Disable only after a failed outbound request at least three days after the
  warning email was accepted by the email provider, with no intervening
  success. Quiet endpoints are not disabled solely because time has passed.
- A completed `2xx` response resets the incident and cancels pending warning
  notifications. Manual changes to the URL or enabled state also reset it.
  Re-enabling does not replay exhausted deliveries.

The `* * * * *` cron evaluates incidents and sends notifications to workspace
owners and admins. Each stage (`warning` or `disabled`) has one durable
`webhookNotification` outbox record per endpoint/incident, enforced by a unique
constraint. It snapshots the recipients, endpoint, latest failed HTTP result,
and dashboard link. Automatic disablement and its notification are recorded
in the same transaction.

The sender claims each outbox record, rechecks that the incident is current,
and uses a stable Resend idempotency key for retries. Email API errors keep
the record pending, with exponential backoff starting at 60 seconds, positive
jitter, and a one-hour cap. Automatic retries stop 23 hours after the first
send attempt, before Resend's 24-hour idempotency-key retention expires.
Unconfirmed notifications remain stored with `status: failed` and a
`lastError` explaining why retries stopped, for operator review. Abandoned
sending leases can be reclaimed after five minutes. Missing `RESEND_API_KEY`
leaves records pending; the disablement grace period begins only after the
warning has been accepted by the provider.

## Usage Alerts

Successful non-test webhook deliveries record `usageEvent` rows. The worker
checks usage before sending and can emit one usage email per billing period for
each semantic alert kind:

- `warning`
- `critical`
- `exhausted`

The current percentage mapping lives in `src/lib/usage.ts`, not in the database
schema. That lets us move the warning threshold later without sending a second
alert for the same billing period.

## Local Development

```txt
pnpm --filter jobs dev
```

This runs the Worker through `cf dev --mode dev`. Hyperdrive connects to
`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` from `.env`, and
`STORAGE` uses the remote `marbledev` R2 bucket. Trigger the hourly cron with:

```txt
curl -X POST "http://localhost:5173/cdn-cgi/local/explorer/api/local/scheduled?worker=marble-jobs-dev" \
  -H "content-type: application/json" -d '{"cron":"0 * * * *"}'
```

`cf dev` writes the binding types to `.cloudflare/types`. Regenerate them after
changing `cloudflare.config.ts` without running the dev server:

```txt
pnpm --filter jobs cf-typegen
```

Type-check the worker:

```txt
pnpm exec tsc -p apps/jobs/tsconfig.json --noEmit
```

Deploy:

```txt
pnpm --filter jobs run deploy
```

## Configuration

Required bindings and secrets:

- `HYPERDRIVE`: database connection through Cloudflare Hyperdrive.
- `EVENT_QUEUE`: producer binding for `marble-events`.
- `WEBHOOK_DELIVERY_QUEUE`: producer binding for `marble-webhook-deliveries`.
- `APP_URL`: CMS origin for links in webhook failure emails.
- `RESEND_API_KEY`: used for usage alerts and webhook failure emails.
- `REDIS_URL`, `REDIS_TOKEN`: clear the API read cache when a scheduled post
  goes live. They must point at the same Redis as the API Worker.

To supply required secrets, run this command from a terminal.

```sh
pnpm --filter jobs run deploy --secrets-file <env-file>
```

Use `deploy:staging` and the staging secrets file for staging.
