import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migrations = new URL("../../supabase/migrations/", import.meta.url);
const actors = Object.fromEntries(["owner", "directorA", "directorB", "bowlerA", "bowlerB", "trial", "unconfirmed"]
  .map((name, index) => [name, "89000000-0000-4000-8000-00000000000" + (index + 1)]));
const scores = [180, 190, 200, 210, 220];
const forbidden = err => err?.code === "42501";

test("director-only access, complimentary entitlements and two-director prize isolation", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  // The shipped migrations run in local PostgreSQL; Auth identities and claims are fictional.
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key, email_confirmed_at timestamptz, email text, is_anonymous boolean not null default false);
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
    $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid; $$;
    grant usage on schema auth to authenticated, anon;
  `);
  for (const file of readdirSync(migrations).filter(file => file.endsWith(".sql")).sort()) {
    await db.exec(readFileSync(new URL(file, migrations), "utf8"));
  }
  for (const [name, id] of Object.entries(actors)) {
    await db.query("insert into auth.users(id,email_confirmed_at) values ($1,$2)", [id, name === "unconfirmed" ? null : "2026-12-01T12:00:00Z"]);
  }
  await db.query("insert into sa_private.owners values ($1)", [actors.owner]);

  async function as(name, extra = {}) {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(name ? {sub:actors[name],...extra} : extra)]);
    await db.exec(name ? "set role authenticated" : "set role anon");
  }
  const info = async () => (await db.query("select public.sa_account_info() as info")).rows[0].info;
  const comp = async (name, on) =>
    (await db.query("select public.sa_set_complimentary($1,$2) as changed", [actors[name],on])).rows[0].changed;
  const prepare = async (name, cents, ref = "same-entry") =>
    (await db.query("select public.sa_prepare_bowler_result($1,$2,$3,$4,$5,$6) as receipt",
      ["same-event",ref,name,"2026-12-13",scores,cents])).rows[0].receipt;
  const claim = async code =>
    (await db.query("select public.sa_claim_bowler_result($1) as claimed", [code])).rows[0].claimed;
  const history = async () => (await db.query("select * from public.sa_my_bowler_history()")).rows;
  const profile = async (name, number) =>
    db.query("insert into public.sa_bowler_profile(display_name,usbc_claim) values($1,$2)", [name,number]);

  await t.test("guest, unconfirmed and non-director roles cannot manage access or record prizes", async () => {
    await as(null);
    await assert.rejects(prepare("Guest", 25), forbidden);
    await assert.rejects(comp("directorA", true), forbidden);
    await as("unconfirmed");
    await assert.rejects(info(), forbidden);
    await assert.rejects(prepare("Unconfirmed", 25), forbidden);
    await as("bowlerA", {user_metadata:{role:"owner",membership_kind:"active"}});
    assert.equal((await info()).membership_kind,"none");
    await assert.rejects(comp("bowlerA", true), forbidden);
    await assert.rejects(prepare("Bowler", 25), forbidden);
    await profile("Fictional Bowler A", "00-TESTA");
    await as("bowlerB");
    await profile("Fictional Bowler B", "00-TESTB");
  });

  await t.test("only owner grants; two directors operate with no USBC profile and no paid state", async () => {
    await as("owner");
    assert.equal((await info()).membership_kind, "owner");
    assert.equal((await info()).verified_usbc, null);
    const noProfile = () => db.query("select display_name from public.sa_bowler_profile");
    assert.deepEqual((await noProfile()).rows, []);
    assert.equal(await comp("directorA",true), true);
    assert.equal(await comp("directorA",true), false);
    assert.equal(await comp("directorB",true), true);
    await assert.rejects(comp("unconfirmed",true), err => err?.code === "22023");
    for (const who of ["directorA","directorB"]) {
      await as(who);
      const account = await info();
      assert.equal(account.membership_kind, "complimentary");
      assert.equal(account.verified_usbc, null);
      assert.deepEqual((await noProfile()).rows, []);
      await assert.rejects(comp(who === "directorA" ? "directorB" : "directorA", false), forbidden);
      await assert.rejects(history(), forbidden);
    }
    await db.exec("reset role");
    assert.deepEqual((await db.query("select state from sa_private.billing_access")).rows, []);
    const noExpiry = await db.query("select column_name from information_schema.columns where table_schema='sa_private' and table_name='complimentary_directors' and column_name='expires_at'");
    assert.deepEqual(noExpiry.rows, []);
  });

  await t.test("same event/entry references for two equal-role directors isolate prize records and corrections", async () => {
    await as("directorA");
    const a = await prepare("Fictional Director A event", 2700);
    await as("directorB");
    const b = await prepare("Fictional Director B event", 600);
    assert.equal(a.status, "ready");
    assert.equal(b.status, "ready");
    assert.notEqual(a.code, b.code);
    await assert.rejects(db.query("select prize_cents from sa_private.claimable_bowler_results"), forbidden);
    await as("bowlerA");
    assert.equal(await claim(a.code), true);
    assert.deepEqual((await history()).map(x=>x.prize_cents), [2700]);
    await as("bowlerB");
    assert.deepEqual(await history(), []);
    assert.equal(await claim(a.code), false);
    assert.equal(await claim(b.code), true);
    assert.deepEqual((await history()).map(x=>x.prize_cents), [600]);
    await as("directorA");
    assert.deepEqual(await prepare("Fictional Director A corrected", 2100), {status:"updated"});
    await as("bowlerA");
    assert.deepEqual((await history()).map(x=>[x.event_name,x.scratch_scores,x.prize_cents]),
      [["Fictional Director A corrected",scores,2100]]);
    await as("bowlerB");
    assert.deepEqual((await history()).map(x=>[x.event_name,x.scratch_scores,x.prize_cents]),
      [["Fictional Director B event",scores,600]]);
  });

  await t.test("private billing access is provider-only; a revoked comp loses access but the other director is unaffected", async () => {
    await as("directorA");
    await assert.rejects(db.query("select * from sa_private.billing_access"), forbidden);
    await assert.rejects(db.query("insert into sa_private.billing_access values($1,'active',now()+interval '1 year')",[actors.directorA]), forbidden);
    await as("owner");
    // The account owner can set comps but is not a provider writer.
    await assert.rejects(db.query("update sa_private.billing_access set state='active'"), forbidden);
    assert.equal(await comp("directorA",false),true);
    assert.equal(await comp("directorA",false),false);
    await as("directorA");
    assert.equal((await info()).membership_kind, "none");
    await assert.rejects(prepare("Revoked",2500), forbidden);
    await as("directorB");
    assert.equal((await info()).membership_kind, "complimentary");
    assert.equal((await prepare("Other unaffected",750,"yet-another-entry")).status, "ready");
    await db.exec("reset role");
    const audit = (await db.query("select subject_id,actor_id,action from sa_private.complimentary_audit order by recorded_at")).rows;
    assert.deepEqual(audit.map(a=>[a.subject_id,a.actor_id,a.action]), [
      [actors.directorA,actors.owner,"grant"],[actors.directorB,actors.owner,"grant"],[actors.directorA,actors.owner,"revoke"]
    ]);
  });

  await t.test("trusted trial applies without a bowler profile and expires from server time", async () => {
    await db.exec("reset role");
    await db.query("insert into sa_private.billing_access values($1,'trialing',now()+interval '1 day')",[actors.trial]);
    await as("trial");
    assert.equal((await info()).membership_kind, "trialing");
    assert.equal((await info()).verified_usbc, null);
    assert.equal((await prepare("Fictional trial event",null)).status,"ready");
    await db.exec("reset role");
    await db.query("update sa_private.billing_access set expires_at=now()-interval '1 second' where user_id=$1",[actors.trial]);
    await as("trial");
    assert.equal((await info()).membership_kind, "none");
    await assert.rejects(prepare("Trial expired",0), forbidden);
  });
});
