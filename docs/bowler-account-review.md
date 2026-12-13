# Bowler account review

Accounts are optional and free for bowlers. An account is never required to enter an event or view public results. This branch has no live signups, payment activation, or changes to the live results feed.

## What to try with fictional data

1. From the staging results page, open **Bowler account (optional)**. A guest can skip it and still use the results page.
2. Create a test account with an email address and password, then confirm the email before signing in. Save a display name and a private USBC number to finish setting up the bowler account. The number is required before you can link or view private results. USBC itself is not connected. A self-reported number cannot sign in until the owner independently verifies it and the trusted [number sign-in bridge](usbc-login-review.md) is configured.
3. Sign in as a staging director. [Register and score a fictional guest, settle the session, and prepare the result from the finalized entry](finalized-claim-handoff.md). The guest does not enter their own scores. For example: 180, 190, 200, 210, 220 and $25.50. Copy the result code only for the intended bowler.
4. Sign in as the bowler. Enter the result code. The entry appears in **My linked results** with a 200.0 scratch average, 220 high game and $25.50 in recorded prizes. Clicking through as a guest or signing into a different bowler account does not show that private history.
5. A code works only once and expires after 30 days. If an unclaimed code goes missing, saving the same entry as its original director replaces the old code. Corrections to already linked entries stay linked to the same account and do not generate a new code.

Reported winnings are a record, not money paid out. The summary is limited to the most recent 50 linked results. Unrecorded winnings are not treated as zero.

## Before enabling a real beta

- Provision a separate Supabase staging database and auth environment. Apply the account migrations there in filename order. Run the [account staging checks](accounts-staging.md), including real confirmation mail and account recovery with test addresses. The review build refuses to use the known live Supabase project.
- Repeat the tested finalized receipt handoff in the hosted staging environment. Scratch scores and settled side-action awards are taken from that finalized entry, so the director does not retype them. Tournament prize plans remain unsupported for this handoff.
- Keep USBC numbers, result codes, earnings and account identifiers off the public results feed. Never use a public roster name to decide which private account gets a result.

## Local verification

```sh
npm --prefix tests/accounts ci
npm --prefix tests/accounts test
CHROMIUM_BIN=/path/to/chromium python tests/accounts/browser_smoke.py
```

The browser fixture mocks Supabase Auth and confirms the mobile flow. SQL tests use an isolated PostgreSQL database with fictional users to check that only directors can prepare results, only the account that claimed an entry can read it, and an expired or redeemed code cannot be reused. These tests do not send email.
