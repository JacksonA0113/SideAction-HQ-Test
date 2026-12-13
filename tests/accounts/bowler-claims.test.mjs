import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { prizeCents, resultCode, summarizeHistory } from "../../bowler-history.mjs";
import { stagingAccountsReady } from "../../accounts-config.mjs";

const dir = new URL("../../supabase/migrations/", import.meta.url);
// This suite verifies migration from the pre-USBC-required fixture to the
// specific migration that introduces that required field.
const through = "20261211210103_require_bowler_usbc.sql";
const migrations = readdirSync(dir).filter(n => n.endsWith(".sql") && n <= through).sort();
const users = Object.fromEntries(["owner","director","bowler","other","unconfirmed"].map((k,i) =>
  [k,"9e000000-0000-4000-8000-00000000000"+(i+1)]));
const draft = ["mock-event", "mock-entry", "Fictional Five-Game Sweeper", "2026-12-11", [180,190,200,210,220], 2550];

test("optional prizes and scratch statistics use exact cents and handle a zero score", () => {
  assert.equal(prizeCents(""),null);
  assert.equal(prizeCents("25.50"),2550);
  assert.equal(prizeCents("0"),0);
  assert.throws(() => prizeCents("1.005"));
  assert.throws(() => prizeCents("-10"));
  assert.deepEqual(summarizeHistory([
    {scratch_scores:[0,220],prize_cents:null},{scratch_scores:[180,200],prize_cents:1550}
  ]), {results:2,games:4,average:150,high:220,recordedPrizes:1550});
  assert.equal(summarizeHistory([]).recordedPrizes,null);
});

test("review build rejects live config and privileged credentials", () => {
  const settings={enabled:true,supabaseUrl:"https://test.supabase.co",supabasePublishableKey:"sb_publishable_mock"};
  assert.equal(stagingAccountsReady(settings),true);
  assert.equal(stagingAccountsReady({...settings,supabaseUrl:"https://aupgeqambqpxmuhdmadb.supabase.co"}),false);
  assert.equal(stagingAccountsReady({...settings,supabasePublishableKey:"sb_secret_mock"}),false);
  assert.equal(stagingAccountsReady({...settings,enabled:false}),false);
});

test("private result receipts in an isolated Postgres database", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users (id uuid primary key, email_confirmed_at timestamptz);
    create function auth.jwt() returns jsonb language sql stable
      as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb); $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid; $$;
    grant usage on schema auth to authenticated,anon;
  `);
  for (const m of migrations.slice(0,-1)) await db.exec(readFileSync(new URL(m,dir),"utf8"));
  for (const [k,id] of Object.entries(users)) {
    await db.query("insert into auth.users values($1,$2)",[id,k==="unconfirmed"?null:"2026-10-01T00:00:00Z"]);
  }
  await db.query("insert into sa_private.owners values($1)",[users.owner]);
  await db.query("insert into sa_private.complimentary_directors(user_id,granted_by) values($1,$2)",[users.director,users.owner]);
  await db.query("insert into public.sa_bowler_profile(user_id,display_name) values($1,'Legacy incomplete')",[users.other]);
  await db.exec(readFileSync(new URL(migrations.at(-1),dir),"utf8"));
  const as = async (k) => {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claims',$1,false)",[k?JSON.stringify({sub:users[k]}):"{}"]);
    await db.exec(k?"set role authenticated":"set role anon");
  };
  const prepare = async (args=draft) =>
    (await db.query("select public.sa_prepare_bowler_result($1,$2,$3,$4,$5,$6) as result",args)).rows[0].result;
  const claim = async code => (await db.query("select public.sa_claim_bowler_result($1) as result",[code])).rows[0].result;
  const history = async () => (await db.query("select * from public.sa_my_bowler_history()")).rows;
  const noAccess = error => error.code === "42501";
  let original, current;

  await t.test("bowling as a guest remains possible, private features require a confirmed account", async () => {
    await as(null);
    await assert.rejects(history(),noAccess);
    await assert.rejects(claim(null),noAccess);
    await as("unconfirmed");
    await assert.rejects(history(),noAccess);
    await as("bowler");
    await assert.rejects(history(),noAccess);
    await assert.rejects(claim("9e000000-0000-4000-8000-000000000001"),noAccess);
    await assert.rejects(db.query("select * from public.sa_my_registration_results()"),noAccess);
    await assert.rejects(db.query("insert into public.sa_bowler_profile(display_name) values('Missing number')"),
      e=>e.code==="23514");
    await db.query("insert into public.sa_bowler_profile(display_name,usbc_claim) values('Mock Bowler','00-TEST0')");
    assert.deepEqual(await history(),[]);
    await assert.rejects(db.query("update public.sa_bowler_profile set usbc_claim=null"),e=>e.code==="23514");
    await assert.rejects(prepare(),noAccess);
    await assert.rejects(db.query("select * from sa_private.claimable_bowler_results"),noAccess);
  });

  await t.test("only a director issues receipts; a retry for an unclaimed entry replaces the old code", async () => {
    await as("director");
    await assert.rejects(prepare([...draft.slice(0,4),[301],0]),e=>e.code==="22023");
    await assert.rejects(prepare([...draft.slice(0,5),-1]),e=>e.code==="22023");
    original = await prepare();
    current = await prepare();
    assert.equal(resultCode(current.code),current.code);
    assert.notEqual(original.code,current.code);
    await assert.rejects(history(),noAccess);
    await db.exec("reset role");
    const details=(await db.query("select claim_hash,bowler_id from sa_private.claimable_bowler_results")).rows[0];
    assert.equal(details.claim_hash.length,32);
    assert.equal(details.bowler_id,null);
  });

  await t.test("guest can create an account later and claim five scores and winnings exactly once", async () => {
    await as("bowler");
    assert.equal(await claim(original.code),false);
    assert.equal(await claim(""),false);
    assert.equal(await claim("a".repeat(100)),false);
    assert.equal(await claim(current.code.toUpperCase()),true);
    const [r] = await history();
    assert.deepEqual(r.scratch_scores,draft[4]);
    assert.equal(r.prize_cents,2550);
    assert.deepEqual(Object.keys(r).sort(),["event_date","event_name","prize_cents","scratch_scores"]);
    assert.equal(await claim(current.code),false);
    await as("other");
    await assert.rejects(history(),noAccess);
    await db.query("update public.sa_bowler_profile set usbc_claim='00-TEST1'");
    assert.equal(await claim(current.code),false);
    assert.deepEqual(await history(),[]);
  });

  await t.test("a director correction keeps the same claimant; a different director cannot replace it", async () => {
    const corrected=[...draft.slice(0,4),[0,190,200,210,220],1850];
    await as("owner");
    const secondDirector=await prepare([...draft.slice(0,5),900]);
    assert.equal(secondDirector.status,"ready");
    await as("director");
    assert.deepEqual(await prepare(corrected),{status:"updated"});
    await assert.rejects(history(),noAccess);
    await as("bowler");
    const visible=await history();
    assert.equal(visible.length,1);
    assert.deepEqual(visible[0].scratch_scores,corrected[4]);
    assert.equal(visible[0].prize_cents,1850);
  });

  await t.test("expired receipts fail; deleting an account does not reactivate a used code", async () => {
    await as("director");
    const expired=await prepare([draft[0],"expired-entry",...draft.slice(2)]);
    await db.exec("reset role");
    await db.query("update sa_private.claimable_bowler_results set claim_expires_at=now()-interval '1 second' where registration_ref='expired-entry'");
    await db.query("delete from auth.users where id=$1",[users.bowler]);
    await as("other");
    assert.equal(await claim(expired.code),false);
    assert.equal(await claim(current.code),false);
    assert.deepEqual(await history(),[]);
    await as("director");
    assert.deepEqual(await prepare(),{status:"updated"});
  });
});
