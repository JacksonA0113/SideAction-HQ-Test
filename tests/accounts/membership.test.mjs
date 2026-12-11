import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migrations = new URL("../../supabase/migrations/", import.meta.url);
const migrationName = readdirSync(migrations).find(name => name.endsWith("_sideaction_accounts_memberships.sql"));
const users = {
  owner: "f1000000-0000-4000-8000-000000000001",
  director: "f1000000-0000-4000-8000-000000000002",
  bowler: "f1000000-0000-4000-8000-000000000003",
  other: "f1000000-0000-4000-8000-000000000004",
  unconfirmed: "f1000000-0000-4000-8000-000000000005",
};
const membershipNumber = "00-TEST0";

test("isolated PostgreSQL account and director policy", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  // Minimal Supabase Auth substrate. No provider, hosted project or payment API is used.
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users (id uuid primary key, email_confirmed_at timestamptz);
    create function auth.jwt() returns jsonb language sql stable
      as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb); $$;
    create function auth.uid() returns uuid language sql stable
      as $$ select (auth.jwt()->>'sub')::uuid; $$;
    grant usage on schema auth to authenticated, anon;
  `);
  await db.exec(readFileSync(new URL(migrationName, migrations), "utf8"));
  for (const [label, uid] of Object.entries(users)) {
    await db.query("insert into auth.users values($1, $2)", [uid, label === "unconfirmed" ? null : "2026-10-01T00:00:00Z"]);
  }
  await db.query("insert into sa_private.owners values($1)", [users.owner]);

  async function as(user, extra = {}) {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(user ? {sub: user, ...extra} : extra)]);
    await db.exec(user ? "set role authenticated" : "set role anon");
  }
  const query = (sql, params) => db.query(sql, params);
  const kind = async () => (await query("select public.sa_account_info()->>'membership_kind' as kind")).rows[0].kind;
  const deny = (sql, args, code = "42501") => assert.rejects(query(sql, args), error => error.code === code);
  const setComp = (id, grant) => query("select public.sa_set_complimentary($1, $2) as changed", [id, grant]);
  const profile = (name, number = null, optIn = false) =>
    query("insert into public.sa_bowler_profile(display_name,usbc_claim,link_future_results) values($1,$2,$3)", [name, number, optIn]);
  const recordCall = "select public.sa_record_registration_result($1,$2,$3,$4,$5,$6) as id";
  const resultArgs = ["mock-event", "mock-entry-1", "Five-game mock event", "2026-12-11", [185,199,203,214,220], membershipNumber];
  const myResults = () => query("select * from public.sa_my_registration_results()");

  await t.test("guest and unconfirmed accounts cannot call member features", async () => {
    await as(null);
    await deny("select public.sa_account_info()");
    await deny("select * from public.sa_bowler_profile");
    await as(users.unconfirmed);
    await deny("select public.sa_account_info()");
    await as(users.other, {is_anonymous: true});
    await deny("select public.sa_account_info()");
  });

  await t.test("bowler profile is optional, private, and self-reported", async () => {
    await as(users.bowler);
    assert.equal(await kind(), "none");
    await profile("Mock Bowler", membershipNumber, true);
    const info = (await query("select public.sa_account_info() as info")).rows[0].info;
    assert.equal(info.verified_usbc, null);
    await as(users.other);
    assert.deepEqual((await query("select * from public.sa_bowler_profile")).rows, []);
    await profile("Mock Other", membershipNumber, true); // A claim cannot reserve someone else's number.
    await deny("update public.sa_bowler_profile set user_id=$1", [users.bowler]);
    assert.equal((await query("update public.sa_bowler_profile set display_name='Changed' where user_id=$1 returning user_id", [users.bowler])).rows.length, 0);
    await deny("select public.sa_set_verified_usbc($1,$2)", [users.other, membershipNumber]);
  });

  await t.test("complimentary access requires a verified owner action", async () => {
    await as(users.director);
    await deny("select public.sa_set_complimentary($1,true)", [users.director]);
    await deny(recordCall, resultArgs);
    await as(users.owner);
    assert.equal(await kind(), "owner");
    await deny("select public.sa_set_complimentary($1,true)", [users.unconfirmed], "22023");
    assert.equal((await setComp(users.director, true)).rows[0].changed, true);
    assert.equal((await setComp(users.director, true)).rows[0].changed, false);
    await as(users.director);
    assert.equal(await kind(), "complimentary");
    await deny("select public.sa_set_complimentary($1,true)", [users.other]);
  });

  await t.test("manual verification is unique and does not expose claimed account data", async () => {
    await as(users.owner);
    await deny("select public.sa_set_verified_usbc($1,$2)", [users.bowler, "00-WRONG"], "22023");
    await query("select public.sa_set_verified_usbc($1,$2)", [users.bowler, membershipNumber]);
    await deny("select public.sa_set_verified_usbc($1,$2)", [users.other, membershipNumber], "23505");
    await as(users.bowler);
    assert.equal((await query("select public.sa_account_info()->>'verified_usbc' as verified")).rows[0].verified, membershipNumber);
  });

  await t.test("director can record five games, only the verified opted-in bowler sees them", async () => {
    await as(users.director);
    await deny(recordCall, resultArgs.map((arg, i) => i === 4 ? [185,199,203,301,220] : arg), "22023");
    const recorded = (await query(recordCall, resultArgs)).rows[0].id;
    assert.match(recorded, /^[0-9a-f-]{36}$/);
    assert.equal((await query(recordCall, resultArgs)).rows[0].id, recorded);
    assert.deepEqual((await myResults()).rows, []);
    await as(users.bowler);
    assert.equal((await myResults()).rows.length, 1);
    const row = (await myResults()).rows[0];
    assert.deepEqual(row.scratch_scores, resultArgs[4]);
    assert.deepEqual(Object.keys(row).sort(), ["event_date","event_name","scratch_scores"]);
    await query("update public.sa_bowler_profile set link_future_results = false");
    await as(users.director);
    await query(recordCall, resultArgs.map((arg, i) => i === 1 ? "mock-entry-2" : arg));
    await as(users.bowler);
    assert.equal((await myResults()).rows.length, 1);
    await as(users.other);
    assert.deepEqual((await myResults()).rows, []);
  });

  await t.test("owner revocation is immediate; expired provider rows do not grant access", async () => {
    await as(users.owner);
    assert.equal((await setComp(users.director, false)).rows[0].changed, true);
    assert.equal((await setComp(users.director, false)).rows[0].changed, false);
    await as(users.director);
    assert.equal(await kind(), "none");
    await deny(recordCall, resultArgs);
    await db.exec("reset role");
    assert.deepEqual((await query("select action from sa_private.complimentary_audit order by recorded_at")).rows.map(r => r.action), ["grant","revoke"]);
    await query("insert into sa_private.billing_access values($1,'trialing',now()+interval '2 days')", [users.director]);
    await as(users.director);
    assert.equal(await kind(), "trialing");
    await query(recordCall, resultArgs.map((arg, i) => i === 1 ? "mock-entry-3" : arg));
    await db.exec("reset role");
    await query("update sa_private.billing_access set expires_at=now()-interval '1 second' where user_id=$1", [users.director]);
    await as(users.director);
    assert.equal(await kind(), "none");
    await deny(recordCall, resultArgs);
  });
});
