# Separate guest results boards

This change is opt-in for a separately configured stage. It does not replace the existing league results link or write to legacy live_board storage.

## Director and guest flow

1. In stage, enable enableEventBoards and apply the account migrations, followed by isolated_event_boards. Keep sa_private out of the Data API exposed schemas; only the narrow public wrappers belong in public. An authorized director opens **Session tools → Publish this event for guests**, provides a public event title and confirms the names and scores to share.
2. Copy or open the result URL, or download the event QR to print. The printed event QR encodes the same URL, with an opaque random board ID. Generating the QR uses the bundled JavaScript, not an external service. Guests open this URL in a signed-out browser and never need an account. A missing, invalid or unavailable event does not fall back to another event or the legacy board.
3. Corrections are explicit: republish from the same session. The guest link and QR stay the same, and guest results refresh automatically. Starting a new session creates a new event link for that director. A different director, even using the same local session reference, cannot replace the first director's board. Keep the same local session/backup for corrections; the stage does not remotely synchronize full director workspaces.
4. Publish only public display names and results. The scoped board doesn't carry private account IDs, emails, USBC fields, claim codes, payout records, full session backups, or prior-event history. Anyone with the current event link can view its published results.

The QR implementation is bundled from the MIT-licensed qrcode-generator 2.0.4 (Kazuhiko Arase), built with esbuild 0.25.12. The exact npm sha512 integrity is mZSiP6RnbHl4xL2Ap5HfkjLnmxfKcPWpWe/c+5XxCuetEenqmNFf1FH/ftXPCtFG5/TDobjsjz6sSNL0Sr8Z9g==.

## Acceptance checks

- Local PostgreSQL-compatible policy test: with two fictional directors, deliberately use the same session reference. Verify different public IDs, re-publish a correction under the original ID, keep the other event stable and reject publishing as a guest, bowler, anonymous Auth account or unconfirmed director. Only the public read RPC can expose the exact requested board; no table listing, session reference, director ID or nested private metadata is returned.
- Local browser fixture: two directors publish A and B; two independent signed-out 390 px browsers load separate guest links. Change A's score and observe the new result at A's unchanged link; B is unaffected. Reloading the director keeps the original link on republish. A post-publish private backup restored in a fresh browser for the same director also keeps the link: correcting A after restore updates A for the signed-out guest, with B unchanged. Starting a new session gets a third link. Invalid link does not use local storage or the legacy board. QR was decoded independently to the exact normal guest route.
- Hosted acceptance is still required: an isolated provider project with fixture directors only, the staged host and guest route on a public HTTPS test origin, two truly signed-out phones and checks of the same A/B/correction process. Scan the downloaded QR from a second screen, confirm the test origin and event on the phone, and verify no one touched the live database or existing printed league QR.
