# Isolated beta: a guest result becomes private history

The **Private result handoff** in the host’s **Statistics & Leaderboard** is the integrated path. It stays hidden unless staging is configured. Use a different browser origin from live Pages, a separate Supabase project, and only fictional bowlers. Never enter a production key or real league data. An enabled or invalid staging configuration prevents the host page from connecting to the legacy live cloud. **Open results** in Session Tools uses the same-browser public preview, not the live feed.

1. Apply the account migrations in filename order in staging. Use a confirmed owner/director and a separate confirmed bowler account. Sign in as the director in the staging Accounts page, then open the host. Guests and signed-in bowlers are blocked from staging registration and score entry and can still open public results.
2. Register fictional names with no accounts. Give each bowler a lane and enter every scratch score in Quick Score Entry. Only the guest’s opaque registration reference is used for the private handoff. A name, USBC number or public standings row cannot claim a result.
3. Lock registration, finish the side events, reconcile entry charges and refunds, and record the **mock** settled winnings. This workflow does not collect or pay money.
4. Open **Statistics & Leaderboard → Finalize / update current session**, then **Private result handoff**. Select one verified entry, review that row’s scores and recorded prizes, and explicitly prepare the private result. Share the one-time code privately with that bowler. It expires after 30 days and is never added to the public board, archives, storage, analytics, links, or event logs. The private claim table stores only its token hash.
5. Create or sign in to the bowler account later. Finish the private profile, then redeem the code. The entry appears once in **My linked results**. A guest or a different account cannot read it.
6. Correct the score, reconcile any affected balances, and finalize the same session again. Prepare the same registration. For an already claimed result the same private history row is updated, with no new code. For an unclaimed entry a new preparation rotates the previous code.

Missing or duplicate entry references, incomplete session games, unfinalized edits, inconsistent revisions, and unsettled payout data block the integrated handoff. Only the active session can be handed off in this beta; do it before choosing **Start New Session**. Legacy manual staging fixtures are not retroactively linked. Tournament prize plans are not part of the settled side-action ledger yet; the integrated handoff blocks a tournament that has planned prizes rather than logging them as cash earned. Payout history uses the settled side-action award total, not individual event detail. The director is the issuer of the local finalization evidence; the backend validates access, session ownership, version and payload bounds, not an independent bowling center feed. Session dates use the finalized UTC date.

```sh
npm --prefix tests/accounts ci
npm --prefix tests/accounts test
CHROMIUM_PATH=/path/to/chromium python tests/finalized_claim_browser.py
```

The browser test drives the real host registration, score entry, settlement, public preview and claim preparation on a mobile viewport, with a mock Auth/RPC transport. The isolated PostgreSQL suite runs the actual claim RPCs under separate mock director and bowler identities and verifies that a claimed entry is corrected in place. Neither test calls a production database, publishes results, sends email, or issues money. Verify the integrated path in separate hosted staging before real beta use.
