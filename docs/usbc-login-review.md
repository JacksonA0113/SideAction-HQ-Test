# Review: USBC number as a SideAction HQ sign-in ID

This is **not USBC Single Sign-On**, does not use anyone's USBC password, and does not ask for one. It is a stage-only username option for SideAction HQ. It does not create or change a live hosting account.

1. **Bowler setup:** Create a free account using a private email and a SideAction HQ password. Confirm the email; sign in once to add the number. The self-reported number is required for the optional bowler profile, but it cannot sign in, reserve another member's number, or claim anyone's results.
2. **Review:** The SideAction HQ owner independently establishes ownership of the identifier and the exact requesting account, then records the review through owner controls. There is no automated USBC affiliation check. Only one reviewed account can use a given number. A verified number cannot be changed by the account holder; ask the owner to clear review before changing it. Clearing review stops future number sign-ins, not other valid credentials or sessions already issued to that same account.
3. **Bowler sign-in:** With the trusted stage service enabled, enter the reviewed number and the SideAction HQ password. No recovery email lookup is available to the browser. The account holder may still use their own email to finish setup or recover access. A result always needs its separate one-time code.
4. **Director sign-in:** Directors use their existing email sign-in; a director-only account never needs a USBC number. A director who bowls can add the bowler profile on the same account without changing director access. No guest or public result flow requires this feature.

## Staging setup

Use the same separate, disposable Auth/Data API setup described in [Accounts staging](accounts-staging.md). Keep email confirmation on. Apply `20261213160530_usbc_account_sign_in.sql` after the three account migrations. The browser must continue to use a publishable key only. Do not expose `sa_private` as a Data API schema.

Host the review page and the login route on **one trusted origin**. The included Node adapter mounts before static file serving:

```js
import {createNodeUsbcLoginRoute} from "./server/usbc-sign-in-node.mjs";
const usbcRoute = createNodeUsbcLoginRoute({
  origin: env.SIDEACTION_REVIEW_ORIGIN,
  supabaseUrl: env.SIDEACTION_STAGING_SUPABASE_URL,
  publishableKey: env.SIDEACTION_STAGING_PUBLISHABLE_KEY,
  serverKey: env.SIDEACTION_STAGE_SERVICE_KEY,
  rateKey: env.SIDEACTION_RATE_HMAC_KEY, // random 32+ byte server-only value
});
// In the Node HTTP request listener, before the static-file route:
if (await usbcRoute(req, res)) return;
```

The Supabase URL is the common Auth and Data API origin. The server accepts a fresh secret key, or a legacy service JWT only on loopback for the local fixture. The known live project is excluded. Enable `enableUsbcSignIn:true` **only in the isolated local deployment config**, after the route and migration are verified. Do not add server credentials to the browser settings. GitHub Pages by itself cannot host the route. Internet-accessible staging needs an approved service host and a load test; TLS, a bounded-concurrency ingress, and sustained rate limits are not supplied by this static site or Node fixture. Trust only the socket or a platform-authenticated address, not a caller-provided forwarding header. If supported and explicitly configured on hosted Supabase, a trusted original address can be forwarded to Auth using its server-key/IP forwarding feature. The default leaves that off.

Failed lookup, incorrect credentials, unconfirmed email, and revoked identity share one generic reply and a padded response under a bounded upstream deadline. PostgreSQL caps attempts globally and by keyed hashes of address and number, keeping the short-lived buckets private. These are conservative review limits. Test the shared-address experience at bowling-alley scale before any production rollout. The number-to-email binding is checked again before the server releases the Auth session, and the reply contains only the two tokens needed for the browser's regular session setup. Never record the endpoint body, tokens, recovery emails, or account lookups in logs, URLs, or analytics.

## Acceptance and limits

- `npm --prefix tests/accounts ci && npm --prefix tests/accounts test` exercises actual PostgreSQL permissions and the service route with mocked provider responses. It verifies self-claims cannot sign in or override reviewed IDs, server-only lookup, duplicate review protection, guest and director coverage, rate limits, generic failures, and tokens only on the intended verified account.
- `CHROMIUM_BIN=<chromium> python tests/accounts/browser_smoke.py` checks the default-off unconfigured state, confirmed-email flow wiring, director-only and owner UI, reviewed-number browser wiring, private result linkage, and no cross-account scoring in a local browser with mocked provider/bridge calls.
- Before any enablement beyond review, test with disposable signups and confirmation emails on a real isolated Supabase stack. Confirm unknown numbers, unreviewed numbers, and wrong passwords fail identically. Record the operator's review for the test accounts, test private number login and sign-out, and verify a director without a bowler number still signs in. Do not contact real bowlers or apply it to the live database for this test.
