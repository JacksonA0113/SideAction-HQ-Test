# SideAction HQ release check — December 14, 2026

**Hold the full release.** This is the test build, not permission to change production. The public site and printed `results.html` QR still use the existing deployment.

## What passed in isolation

- The account and database tests cover the four required signup fields, confirmed email, verified USBC sign-in, separation of ordinary bowlers from directors, and private result claims applied once. The browser rehearsal covers signup, recovery UI, guest access, and owner-only complimentary membership. See [the real local Auth and disposable mailbox rehearsal](isolated-auth-rehearsal.md) for the email boundary.
- Browser walkthroughs used the host and guest entry points for registration, lane-filtered five-game score entry, public results on phone and desktop, a tournament roll-off, separate Doubles payouts and bracket refunds, and private history updated by a director's correction. No real payouts or pickup of live results was attempted.
- **Fixed in this review**: forward and reverse handicap brackets now show the totals that determine advancement. Test: scratch 210/195 becomes handicap 225/235; correcting 195 to 184 changes the handicap total to 224 and flips the winner. Scratch divisions remain scratch. Older published boards without adjusted scores display their values as scratch, not estimated handicap.

## Required before production

1. Host the account service and run against an isolated Supabase project first. GitHub Pages cannot run the Node account services. Set up an approved email sender; verify delivery, confirmation, recovery and correct redirect URLs from an outside-team test inbox. Confirm the production release configuration only after staging passes; the review deliberately rejects the live backend. Do not replace the old director workspace or sign-in accidentally.
2. Provide a separately published result board per event before giving another director access. The legacy published viewer uses a single shared row; the review's same-browser preview does not prove publication. With two fictional directors, publish two events and open their links in separate signed-out browsers. Confirm the second event doesn't replace the first and corrections appear on the right board. Keep the existing printed league link intact and don't publish private account details, claim codes, or the private payout ledger.
3. Rerun guest access, director-only registration/scoring, payouts and refunds, and the registration-to-private-history path against the hosted staging build. Use a comp-only pilot unless Stripe sandbox checkout and reconciliation are separately verified. No charge or real director invitation is part of this check.
