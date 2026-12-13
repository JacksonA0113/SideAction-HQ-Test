# Blind Draw Doubles payout review

This is an isolated review build; the GitHub Pages site and live database were not changed. The payout center computes and records awards. It does not send money.

1. Register nine fictional bowlers in a $3 handicap bracket, and the first eight in Doubles with one partner each. Lock registration, set the Doubles fee to $5 per partner, and generate the draws.
2. Enter three scores for the bracket. Doubles must rank four teams by their handicap-adjusted **Game 2** scores, regardless of the other games. With distinct ranks, Doubles collects $40: first-place partners each receive $12, second-place partners each receive $6, and the host gets $4. For the full bracket, first gets $15, second gets $6, host gets $3, and the ninth entry refunds $3.
3. Inspect the per-bowler rows and event labels, not just the totals. The combined $67 entry charges, $3 refund, $57 confirmed winnings and $7 host share are also possible with the wrong recipient amounts. In the named regression fixture, the bowler who wins both first prizes gets $27, not $33.
4. In **Combined payout center**, change the Doubles percentages for a fictional test to 70/20/10. The first pair should now get $14 per partner and second $4. Correct Game 2 to swap the ranking before recording payment, then reload. Rule and corrected awards should persist, and bracket funds stay separate.
5. The default for a new session is 60/30/10 of Doubles entry charges. An older active session with only the previous manual amount does not automatically change its payouts; the director must review it. After winnings are recorded or the session is finalized, the Doubles fee and split are locked.
6. If a tie affects a paid place, or too few teams are drawn for the selected paid places, Doubles awards are held. Confirm the event's rule and reconcile those cases manually; the app does not infer a tie or refund policy. Partner halves differ by at most one cent when the team prize is odd.

## Tests

- `node --test tests/doubles-payouts.test.cjs` checks the recipient ledger, correction, customization, cent rounding, older sessions, ties, one-team formats and unmatched draws.
- `CHROMIUM_PATH=/path/to/chromium python tests/doubles_payouts_browser.py` uses the host's actual registration, draws, score entry and payout controls at a phone-sized viewport, with all external network calls blocked or mocked.
- Finalized-session attachment to bowler accounts is still separate work. No payment, real data, or real email was used.
