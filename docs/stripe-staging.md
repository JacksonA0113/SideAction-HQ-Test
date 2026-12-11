# Director billing: staging adapter

Not a live endpoint. This branch does not register a webhook, create Stripe
products, accept real cards, grant actual access, or issue refunds. No browser
code imports this module. Side-event entry fees and prize handling are unrelated
to director subscriptions and must not go through this adapter.

The test Checkout offer is USD $10 per month or $99 per year, with one 14-day
trial per eligible director, held as a server-side rule. Checkout asks for a
payment method because the test plan is a recurring subscription. Effective
owner/complimentary access skips Checkout entirely, with no payment method.
Free bowler accounts do not enter Checkout.

## Run the mock tests

    node --test tests/stripe-staging.test.mjs

The tests use synthetic accounts, test-mode-shaped events and URLs, and no
network. They exercise exact plan amounts, auth/role gating, comp bypass,
concurrency, trial eligibility, signed raw-body verification, duplicate
delivery, and cancellation reconciliation. They do not exercise real Stripe,
Supabase Auth, or a persistent billing store.

## Bind only to isolated staging infrastructure

This module expects an authenticated server runtime, never GitHub Pages or a
static browser page. Pin the Stripe Node SDK and a matching snapshot webhook API
version with subscription-item period ends. Inject a factory that constructs
that SDK from the provided sandbox `sk_test_` secret; do not use any live key.
Send environment secrets through the deployment secret manager, not Git,
`localStorage`, client bundles or logs. Return a generic error to the browser
while recording redacted operational errors separately.

1. Once approved, set up an isolated Stripe sandbox and provision separate USD
   $10/month and $99/year one-seat, licensed recurring prices. Use only the
   sandbox IDs, webhook secret, and an isolated HTTPS staging origin and
   Supabase project. The adapter also reads back each Stripe price and checks
   its amount, interval, currency and environment before opening a test session.
2. Expose `checkout(Request)` and `webhook(Request)` as server handlers. Keep
   HTTP and proxy body limits enabled. Do not parse the webhook body before
   handing it to the adapter. Apply member/IP rate limits. Verify the bearer
   through Supabase Auth on the server and map it to
   `{id, confirmed, directorEligible}` from trusted account records; a
   browser-provided plan cannot choose the user, trial, price, or role. Only
   allow a director approved for the beta, including an owner or a comp director.
3. Implement the store below before enabling either route. Do not reuse the
   production project or the single shared live-results row. Reconcile paid
   state from signed webhooks, not the browser redirect.
4. Run a real sandbox card Checkout, abandonment, trial expiration,
   failure/retry, cancellation, and duplicate/reordered webhook rehearsal.
   Confirm users can manage/cancel subscriptions through an approved sandbox
   portal. Only after provider approval and isolated multi-tenant role/data
   testing should paid production work be separately designed and authorized.

## Private store integration contract

Persist account and provider mappings only on the server. No anonymous or
client-authenticated role may write billing access, processed event IDs,
provider identities, or checkout attempts. Never store card fields. Use
authenticated owner-only flow for complimentary access; Stripe cannot set or
revoke that entitlement.

- `reserveCheckout({userId,plan,nowMs})`: atomically lock the director
  account, verify effective membership, confirm eligibility, and permit at
  most one outstanding Checkout or active/trialing membership. Return
  `{kind:'exempt'}` for effective owner/complimentary access and
  `{kind:'active'}` for an active paid plan/trial; neither creates a session.
  For an identical existing open session return
  `{kind:'ready',id,plan,expiresAt,sessionId,url}`. A simultaneous attempt or
  different plan returns `{kind:'pending'}`. For a new attempt issue a random
  UUID and pinned expiry in Unix seconds, for example two hours in the future,
  with `{kind:'reserved',id,plan,expiresAt,trialEligible}`. Keep the same
  metadata, parameters, and UUID on safe retries. Stripe prunes idempotency
  keys after at least 24 hours; never issue a replacement until provider
  reconciliation confirms the old checkout cannot be completed. Keep the
  trial-consumed marker independently of transient subscription states and
  do not mark a trial consumed merely for opening Checkout.
- `rememberCheckout({userId,attemptId,sessionId,url})`: compare-and-set the
  reserved user's session binding. Its URL is returned only to that account.
  If a Stripe call times out, keep the reservation protected. Recover against
  the same idempotency key, not a fresh session. Reconcile provider-completed
  but locally unconfirmed reservations before releasing them.
- `applySubscriptionEvent({attemptId,eventId,subscriptionId},readCurrent)`:
  serialize by account/attempt, inspect an existing completed provider
  binding, and deduplicate event IDs within the update transaction. Pass
  `{sessionId,plan}` to `readCurrent`; it checks the provider's Checkout
  subscription reference and obtains the current subscription, not a stale
  webhook snapshot. Reject conflicting provider IDs and ensure another
  subscription cannot overwrite renewed access. Commit
  `{state,expiresAt,trialStarted}` to the stage migration's
  `sa_private.billing_access(user_id,state,expires_at)`, while storing provider
  IDs, event deduplication, and the sticky trial-used marker privately; the
  adapter returns 503 rather than acknowledging an uncommitted relevant event.
  Refresh and reconcile occasionally in stage to detect missed webhook
  deliveries. Access expires at the signed trial/billing boundary even if a
  later event is delayed. Never overwrite effective owner/complimentary access.

## Primary references

- [Stripe Checkout Session creation](https://docs.stripe.com/api/checkout/sessions/create)
- [Stripe subscription trials](https://docs.stripe.com/billing/subscriptions/trials)
- [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests)
- [Stripe webhook signatures and event delivery](https://docs.stripe.com/webhooks)
- [Stripe subscription-item billing periods](https://docs.stripe.com/changelog/basil/2025-03-31/deprecate-subscription-current-period-start-and-end)
