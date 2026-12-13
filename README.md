# SideAction HQ beta review

This branch is a review build. It is not merged or deployed. Use fictional bowlers and scores, and do not sign in with a live director account while testing.

| Area | Review status |
|---|---|
| Score entry | Set 3–30 games per session. Pick a lane and game, enter and correct scores, and see scored/missing counts. The settings and scores survive reload. |
| Side action | Brackets, Eliminators and side pots keep their three-game window. Blind Draw Doubles still uses Game 2. Extra tournament games do not change side-event fees or payouts. |
| Doubles reconciliation | [Review](docs/doubles-payout-review.md) tests each recipient and keeps brackets and refunds separate. Configurable 60/30/10 default; real payout handling is unchanged on the live site. |
| Tournament mode | Optional singles sweeper or qualifying plus single-elimination match play, scratch or handicap, cut and seeding, roll-offs, standings and a separate payout plan. |
| Results | Responsive black-and-gold board with event and bowler filters, brackets, scores and standings. The host's local preview is separate from the published feed. |
| Accounts and comp memberships | [One-form bowler signup](docs/simple-bowler-signup.md) with full name, email, password and USBC number; [isolated confirmation and reset](docs/isolated-auth-rehearsal.md) passed. Reviewed-number login and director-only score entry are staged; live signups remain off. |
| Private results | [Finalized host entry, private claim and correction](docs/finalized-claim-handoff.md) tested without exposing identifiers in the public results. |
| Director billing | $10 monthly / $99 annually with a 14-day trial is staged in a disabled, mock-tested Stripe adapter. No live checkout, card collection, payment or membership grant. |

## Review steps

See the [five-game rehearsal](docs/tournament-beta.md) and [bowler-account review](docs/bowler-account-review.md), [accounts staging guide](docs/accounts-staging.md), and [billing setup notes](docs/stripe-staging.md). In the browser rehearsal, eight mock bowlers enter five scores apiece, then the tournament standings and payout plan are checked against their side-event results. The sample card of 180 / 190 / 200 / 210 / 220 with +24 per game is **1,000 scratch and 1,120 handicap** in the five-game event; its separate three-game handicap pot is **642**.

Run the browser tests with Python Playwright and a compatible Chromium binary. The tests use local data and block live backend calls:

```sh
CHROMIUM_PATH=/path/to/chromium python tests/test_score_entry.py
CHROMIUM=/path/to/chromium python tests/public_results_browser.py
CHROMIUM_PATH=/path/to/chromium python tests/tournament-browser.py
node --test tests/*.test.cjs tests/stripe-staging.test.mjs
npm --prefix tests/accounts ci && npm --prefix tests/accounts test
CHROMIUM_BIN=/path/to/chromium python tests/accounts/browser_smoke.py
```

Before real director onboarding, verify hosted staging and payment-provider integration, separate each director’s live results and workspaces, and confirm the exact event format and payout rules for the pilot. The staged tournament mode does not include team, stepladder or best-of-series matches. The test-branch Eliminator uses strict 1:6, so 24 entries pay four places.
