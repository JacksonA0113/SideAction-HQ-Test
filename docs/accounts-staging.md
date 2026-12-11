# SideAction HQ accounts and memberships: isolated staging

This change adds a standalone `accounts.html` preview, a PostgreSQL migration, and tests. It is disabled until a separate staging Supabase project is configured. It does not replace the existing live host login, send invitations, publish scores, attach a live subscription, or charge a card. Do not point the preview at the project's current live result tables or enable it on the main site yet.

## What to review

- Bowlers can create a separate, free email/password account. Verify email before signing in. They can enter an optional, self-reported USBC number. The number is not an official USBC credential and never grants director access. A guest can still bowl and view the public results.
- A confirmed staging account has an opaque account reference. The owner can use the exact, independently confirmed reference to grant or revoke a complimentary lifetime director membership. Grants have no expiration or billing requirement. Other directors cannot award memberships. Trial and paid access expire server-side.
- The owner may record an independent review of a claimed USBC number. An unverified claim does not reserve the number or grant access to results. A regular director can record an isolated mock scoring record against an event and registration reference; it links privately only when the exact reviewed number matches and the bowler opted in. The director receives an opaque receipt, not the account's identity. No records are added to public results.
- This preview and database handoff do not automatically migrate old name-based records or record real tournament results. Integration must add a private, explicit transfer from a finalized host session; never infer who owns a history by name or send private account fields into the public results payload. A member-number-plus-password login is not shipped: Supabase Auth's native password sign-in accepts email or phone, not a member number. Only revisit member-number sign-in after establishing verified identity and safe account recovery. See [Supabase password-based Auth](https://supabase.com/docs/guides/auth/passwords).

## Set up separate staging

1. Choose a different Supabase project or a local stack with no real account or tournament data. Apply the migration there alone. Only `public` should be exposed for this feature; keep `sa_private` off the API schema allowlist. Keep email confirmation on. Add the exact staging `accounts.html` URL to the Auth redirect allowlist. Use inboxes set aside for QA or local Mailpit.
2. Set `accounts-staging-config.mjs` locally to that project URL and its **publishable** key, with `enabled: true`. Do not commit a staging connection to a branch that could deploy to the live site. Never put an elevated key or a payment provider secret in the browser. See [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys).
3. Create two or three confirmed **test** accounts. A project operator bootstraps the single owner in a database admin session by inserting the exact verified auth UUID into `sa_private.owners`. Confirm the owner and another test account from different browser profiles. Real Jeromy access must be granted by the owner only after he has a confirmed account and separately approved onboarding; this work did not create or grant that account.
4. Verify sign-up, sign-in, reset and sign-out over the hosted staging path, row-level permissions, owner grant/revoke, opt-in and opt-out, and a fictional five-game registration result. Run Supabase advisors in the staging project after applying the migration and review them before a live rollout.

The director's integration API is `sa_record_registration_result`. Pass stable session and entry references, display name/date of the event, the integer scratch scores, and an optional reviewed number (never in a URL or a public file). Keep account and director access separate from the legacy host login until the latter's organization/data permissions are migrated and tested. The production host and public results routes have not been changed.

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
