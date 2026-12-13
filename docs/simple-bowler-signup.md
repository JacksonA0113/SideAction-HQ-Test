# Bowler signup review

**Sign Up** opens a single form: full name, email, password, and USBC number. Confirm the email to finish; there is no second profile form. Bowlers still enter events and view public results as guests if they skip signup. Score entry, registration management, and payout controls are director-only.

## Isolated setup

1. Apply migrations in filename order to a disposable Supabase database with email confirmation enabled. Mount `createNodeBowlerSignupRoute` from `server/bowler-signup-node.mjs` before static handling. Use the same trusted HTTPS staging site as the account page, or explicit loopback for tests. The route takes the same settings pattern as the [USBC sign-in bridge](usbc-login-review.md), using a server-only key and a random rate-limit key. The staging iframe and private sample site never get the secret key.
2. Enable `enableBowlerSignup:true` in the isolated accounts configuration. The real signup uses the existing Auth service for the password and confirmation. The private staging profile service receives no password. Auth metadata receives only a random opt-in marker, never the full name or USBC number. The profile is created only when Auth confirms the same email address. Unused drafts expire in 24 hours and expired rows are purged on new intake; before hosting, schedule expiry cleanup for quiet periods.
3. The number attaches to that account profile, not to someone else's records. It remains self-reported until independently reviewed. Claim codes are still required for private event history. Email recovery and director sign-in are unchanged. Create separate fictional director accounts via the staging operator if needed; they do not pass through the bowler form.

Browser test: follow [the isolated auth rehearsal](isolated-auth-rehearsal.md) with `SIDEACTION_AUTH_TEST_SIGNUP_BUTTON=1` and the staging route enabled. It confirms the email in a fresh browser context, then verifies the original account can sign in and see its name and USBC number without retyping them. It also exercises password reset. Unit tests cover a copied marker with the wrong email, expiry, consumed markers, and denial of direct access to the private draft table.

No production migrations or hosted signup have been enabled.
