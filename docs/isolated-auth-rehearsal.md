# Isolated auth and director rehearsal

The mobile account flow passed with the real Supabase Auth service (GoTrue 2.199.0), PostgreSQL 17.12, PostgREST 16.8 and Mailpit 1.35.1, on loopback only. Test mail was delivered over SMTP to a disposable inbox. This is not a test of a hosted sender’s delivery to a personal inbox.

- A fictional signup was created. The test password was rejected before confirmation, and opening the actual email link signed the bowler in.
- The profile required a USBC number. Password recovery sent a second email; the original password failed and the replacement password preserved the profile.
- The [reviewed-number sign-in bridge](usbc-login-review.md) denied a self-reported number and wrong password, then authenticated the correct SideAction HQ password for the independently reviewed fictional number. This does not verify USBC membership or use a USBC website password.
- The same signed-in bowler was denied the configured staging host view. A confirmed director may register bowlers and enter scores. Guests can see public results; bowlers can claim their private result history but cannot enter event scores.
- Separate mobile and database tests covered complimentary director role, payout recipients, and the [finalized result handoff](finalized-claim-handoff.md), including correction without a duplicate result.

## Repeat the real mail test

Use a [local Supabase stack](https://supabase.com/docs/guides/local-development/overview), set email confirmation on, and apply the repository migrations only to that disposable database. Configure the accounts page with the publishable key and local Auth API origin. Add the exact accounts page to the local Auth redirect allowlist, and route mail exclusively to [Mailpit](https://mailpit.axllent.org/docs/integration/). No SMTP relay, real test recipient, production secret, or hosted project is required.

```sh
SIDEACTION_AUTH_TEST_PAGE=http://127.0.0.1:8080/accounts.html \
SIDEACTION_AUTH_TEST_API=http://127.0.0.1:54321 \
SIDEACTION_AUTH_TEST_MAILBOX=http://127.0.0.1:54324 \
CHROMIUM_PATH=/path/to/chromium \
python tests/accounts/auth_mail_browser.py
```

Use the inbox and API ports printed by your own stack. To repeat number login separately, mount the [optional server bridge](usbc-login-review.md) on the same **isolated** site origin, enable the staging flag, and verify the unique fictional number through the test owner's account before signing in with it. Do not log passwords, email links, or tokens.

Production signup, hosted sender delivery, staging workspace deployment, and live billing are not enabled by this review.
