# Tournament mode: beta review

Tournament mode starts off. Open **Tournament** from the host toolbar and choose **Enable tournament mode**. It is separate from bracket, doubles, pot and Eliminator rules.

## Five-game sweeper rehearsal

1. In **Quick Score Entry**, set the session game count to 5.
2. Register mock bowlers and assign their lanes. Enter each bowler's five scores in Quick Score Entry.
3. Open **Tournament**. Choose **Sweeper / standings only**, select **Scratch** or **Handicap per game**, choose 5 qualifying games, and enter prize amounts in finishing order if desired.
4. Save and compare standings against hand calculations. In handicap mode, five times the bowler's per-game handicap is added to the scratch total. Incomplete entries are not ranked, and no tournament payouts are calculated until all qualifying scores are entered.
5. If there is a tie in the sweeper standings, the prizes for all tied places are pooled and split, with any leftover penny assigned by bowler name so totals reconcile.

## Qualifying and match play

1. Instead of sweeper, choose **Qualifying + single elimination** and a match play cut of 2, 4, 8, 16 or 32.
2. Record the order from any roll-off that affects the cut or seeds, then choose **Seed match play**. The top seeds receive any byes. High seeds are matched against low seeds.
3. Enter both scratch scores per match. A tie in the selected scoring mode requires recording a roll-off winner.
4. After the final, review the payout plan. Bowlers eliminated in the same round share the prizes for those finishing places. Correcting a match clears any later scores that depend on it. Qualifying corrections after seeding require clearing and reseeding the bracket.
5. **Switch to side action only** hides the tournament without clearing it. Starting a new host session clears the active tournament. No payment or payout is sent by this workflow.

This beta supports singles sweepers and single-game, single-elimination singles matches. It does not cover team tournaments, multi-block qualifying, stepladders, or best-of-series matches.

Run `node --test tests/tournament.test.cjs` for scoring, draw and payout checks. With Python Playwright and Chromium installed, run `python tests/tournament-browser.py` for a synthetic mobile flow. Set `CHROMIUM_PATH` to a working browser executable if it is not on PATH. Both suites use mock bowlers and no live services.
