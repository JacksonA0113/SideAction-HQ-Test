# Start a separate SideAction HQ staging host

For the integrated review branch, use a dedicated Node 22+ process behind an HTTPS reverse proxy, on a new QA-only origin. GitHub Pages continues serving the existing static live site and printed QR; a staging browser must not read or write its Supabase project. Do not point the adapter at production, reuse live credentials, or deploy this as production.

The Node entry point reuses the existing bounded, same-origin signup and USBC login routes, serves the existing browser files from an explicit allowlist, and generates the browser configuration at runtime with **only the Supabase publishable key and feature flags**. It will not serve server source, migrations, secrets, or the legacy production client. Public results on the stage use a board-specific link and a separate Supabase stage. The process only listens on loopback.

## Configure

1. Use a separate Supabase project and fictional director/bowler data. Apply the review migrations in order there. Confirm the four-field browser flow is actually enabled, confirm email is required and password recovery allowed, and keep the provider-managed email sender restricted to an approved test route before testing delivery. The project-managed default SMTP only sends to members of the Supabase team; do not mistake that for verification of a normal bowler's inbox.
2. Set the Auth Site URL and exact permitted callback to the staging origin plus `/accounts.html`. Use the service's exact public HTTPS origin, not a GitHub Pages path or the Node loopback address. Leave confirmation required. Do not use real USBC numbers or production credentials.
3. Inject these variables through the hosting provider's secret/environment mechanism. Do not put values for keys or passwords in the repository, image, command line, or public config. Neither the Node process nor proxy should log request bodies, Authorization, cookies, or exact callback URLs containing tokens or codes.

| Variable | Value |
| --- | --- |
| `SA_STAGE_ORIGIN` | Exact HTTPS staging origin, with no path or trailing credentials. |
| `SA_STAGE_SUPABASE_URL` | The isolated project origin, e.g. `https://fake-test-ref.supabase.co`; use the actual ref, which has no hyphens. |
| `SA_STAGE_SUPABASE_PUBLISHABLE_KEY` | The isolated project's `sb_publishable_` key. |
| `SA_STAGE_SUPABASE_SERVER_KEY` | The isolated project's `sb_secret_` key. Never use a browser assignment. |
| `SA_STAGE_RATE_KEY` | At least 32 bytes of independently generated secret material, retained across restarts so limits remain consistent. |
| `SA_STAGE_EVENT_BOARDS` | `true` after the separate event-board migration and tests pass. |
| `SA_STAGE_PORT` | Optional local port; default 8080. |

4. Run `node server/staging-web.mjs` from the checkout, or package the whole source into a Node image and keep the port internal. A proxy on the same machine, e.g. Caddy, can use:

```caddyfile
qa.example.invalid {
    reverse_proxy 127.0.0.1:8080
}
```

Use your actual approved hostname, preserve the original `Host` on upstream requests, and protect the QA deployment at the network boundary where possible. The current app does not use gateway cookies on the two bridge POST requests; if a gateway requires them, verify a specific `credentials: "same-origin"` adjustment in stage before declaring it usable. Avoid logging callback query strings. This starter does not trust forwarding headers for identity or rate limits; behind a proxy the bridge deliberately applies a shared per-proxy limit suitable for a small rehearsal. Do not turn this QA server into public launch hosting without a trusted per-client ingress setup and corresponding verification.

## Verify

- Run `node --test tests/staging-web.test.mjs`. These tests use the actual staging HTTP entry, actual existing HTML and route code and a mocked provider only. They verify the server refuses the live project, the staging config exposes only the isolated URL and publishable fields, both browser POSTs are handled only on the same origin, and the USBC success response has only session tokens, never the recovery email.
- Open the staging HTTPS site in a phone-sized browser. Confirm the optional bowler path and required full name, email, password and USBC number. Use a controlled, fictional account and a real outside-team inbox only after its sender/recipient test is authorized. Confirm the unconfirmed account cannot sign in and that signup email arrives and verifies. Test password reset first in the same Safari profile that requested it, then request a fresh reset and open it from the iPhone Mail app in a separate browser or on another device. Log email arrival separately from a usable link and a working new password. The PKCE flow normally needs the original browser; if the separate-browser check fails, verify that the instructions send the bowler back to the original browser before treating phone recovery as ready. Disable click tracking for these links. Verify director sign-in, a bowler blocked from score entry, and verified-only USBC sign-in.
- Publish two fictional events as separate directors. From two signed-out devices, verify each board stays on its own link, one director cannot change the other's board, updates apply to the intended event, and private invitations, ledger and account details are not present. Do not redirect the existing printed production QR during this test.
- The health response is local process status only. It does not prove email delivery, Supabase permissions, real messaging routing, event isolation, or production readiness.
