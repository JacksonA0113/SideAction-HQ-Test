# SideAction HQ accounts and memberships: isolated staging

This change adds a standalone `accounts.html` preview, a PostgreSQL migration, and tests. It is disabled until a separate staging Supabase project is configured. It does not replace the existing live host login, send invitations, publish scores, attach a live subscription, or charge a card. Do not point the preview at the project's current live result tables or enable it on the main site yet.

## What to review

- Bowlers can create a free account through [one signup form](simple-bowler-signup.md). Full name, email, password and a self-reported USBC number are required for that form. Confirming the email finishes the profile automatically. Director sign-in and guest results do not depend on bowler setup. The number is not an official USBC credential and never grants director access. A guest can still bowl and view the public results.
- A confirmed staging account has an opaque account reference. The owner can use the exact, independently confirmed reference to grant or revoke a complimentary lifetime director membership. Grants have no expiration or billing requirement. Other directors cannot award memberships. Trial and paid access expire server-side.
- The owner can record an independent review of a USBC number. In the separately configured stage, it becomes a SideAction HQ sign-in ID after review. It is never a result code and grants no director access. There is no connection to USBC.
- A confirmed director enters and settles the fictional scores and payout, then uses the [finalized result handoff](finalized-claim-handoff.md) and gives the one-time code privately to that bowler. The bowler can create an account after the event and add the result to their private history. The dashboard shows recent game scores, scratch average, high game, and recorded prize winnings.
- No live host results are copied. In isolated staging, finalized entries can be handed off only by a confirmed director. The disabled-by-default [USBC sign-in bridge](usbc-login-review.md) uses a verified number to sign in without publishing the person's recovery email. Directors still use email; directors who bowl add a number to the same account.

## Set up separate staging

1. Choose a different Supabase project or a local stack with no real account or tournament data. Apply the account migrations in filename order there alone. Only `public` should be exposed for this feature; keep `sa_private` off the API schema allowlist. Keep email confirmation on. Add the exact staging `accounts.html` URL to the Auth redirect allowlist. Use inboxes set aside for QA or local Mailpit.
2. Set `accounts-staging-config.mjs` locally to that project URL and its **publishable** key, with `enabled: true`. Do not commit a staging connection to a branch that could deploy to the live site. Never put an elevated key or a payment provider secret in the browser. See [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys).
3. Create two or three confirmed **test** accounts. A project operator bootstraps the single owner in a database admin session by inserting the exact verified auth UUID into `sa_private.owners`. Confirm the owner and another test account from different browser profiles. Real Jeromy access must be granted by the owner only after he has a confirmed account and separately approved onboarding; this work did not create or grant that account.
4. Repeat the [successful local auth rehearsal](isolated-auth-rehearsal.md) over the hosted staging path, row-level permissions, owner grant/revoke, opt-in and opt-out, and a fictional five-game registration result. Run Supabase advisors in the staging project after applying the migration and review them before a live rollout.

The preview uses `sa_prepare_bowler_result`, `sa_claim_bowler_result`, and `sa_my_bowler_history`. Only a confirmed active director can prepare or correct an entry. A code expires in 30 days, rotates if an unclaimed entry is saved again, and can be redeemed once by a confirmed account. Anyone who gets the unexpired code can redeem it; do not post codes in public, include them in URLs or add them to analytics. Use stable event and entry references: the same director can correct a linked result without assigning it to a different account. The original score-only API remains for older staging fixtures. See [bowler-account review](bowler-account-review.md) for the full walkthrough. The known production Supabase project is explicitly rejected by this review build.

## Payment provider handoff (not activated)

Approved pricing is **US $10 monthly**, **US $99 annually**, **14-day free trial**, and free bowler accounts. Complimentary access is an owner action, not a checkout, and should never request card details. Membership grants do not automatically cancel an already-running subscription; before granting comp to a previously paying director, reconcile that person's paid plan separately.

Before activating paid plans, provision separate Stripe test Prices for those amount/interval pairs. Use [Stripe-hosted Checkout](https://docs.stripe.com/api/checkout/sessions/create) with a server-side allowlist of the two Price IDs and a server-confirmed Supabase user. Persist checkout attempts, limit retries, protect one trial per eligible account, and use provider idempotency keys. Make the price, renewal cadence, trial end, and cancellation path explicit before payment. Keep card collection entirely on Stripe. Add a private subscription-account mapping and a [signature-verified webhook](https://docs.stripe.com/webhooks/signature) with raw-body validation, unique event receipts, and reconciliation from current provider state. After verification, a trusted reconciliation job updates `sa_private.billing_access` with the effective state and expiry. Do not grant access based on the Checkout return page. Offer the Stripe customer portal for managing paid renewal/cancellation.

Run the sandbox flow from signup through first billing, cancel/expire, grant/revoke/regrant comp without touching paid state, replay a duplicate webhook delivery, and verify retries reconcile in either order. Review the hosting region, provider accounts, receipt/tax settings, and cancellation policy before considering live billing. No Stripe account, card, secrets, Price objects, webhooks, or paid subscriptions have been created by this change.

## Local verification

```sh
npm --prefix tests/accounts ci
npm --prefix tests/accounts test
node --check accounts.mjs
python tests/accounts/browser_smoke.py
```

The Node suite uses PGlite to execute the migration in PostgreSQL with minimal mock Auth metadata and fictional identities. The Playwright smoke test uses a browser fixture for client calls, not live Supabase or Stripe; it requires Python Playwright and Chromium. These tests do not replace staging Auth, Data API, provider webhooks, or checkout acceptance testing.
