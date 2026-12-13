import assert from "node:assert/strict";
import { readdirSync,readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createUsbcLoginHandler,USBC_SIGN_IN_PATH } from "../../server/usbc-sign-in.mjs";

const origin="https://review.example.test", url=origin+USBC_SIGN_IN_PATH;
const options={origin,supabaseUrl:"https://fixture.supabase.co",publishableKey:"sb_publishable_fixture",
  serverKey:"sb_secret_fixture",rateKey:"mock-key-for-test-only-aaaaaaaaaaaaaaaaaaaaa"};
const members={
  owner:"e9000000-0000-4000-8000-000000000001",
  bowler:"e9000000-0000-4000-8000-000000000002",
  other:"e9000000-0000-4000-8000-000000000003",
  director:"e9000000-0000-4000-8000-000000000004",
  pending:"e9000000-0000-4000-8000-000000000005",
  anon:"e9000000-0000-4000-8000-000000000006",
};
const known="00-TEST2", email="mock-bowler@example.test";
const rpcResolve="select public.sa_resolve_usbc_login($1,$2,$3) as account";
const rpcRecheck="select public.sa_usbc_login_still_matches($1,$2,$3) as matches";

test("PostgreSQL restricts verified number lookup to the server",async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,is_anonymous boolean not null default false);
    create function auth.jwt() returns jsonb language sql stable
      as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb); $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid; $$;
    grant usage on schema auth to authenticated,anon;
  `);
  const dir=new URL("../../supabase/migrations/",import.meta.url);
  for(const name of readdirSync(dir).filter(x=>x.endsWith(".sql")).sort()) {
    await db.exec(readFileSync(new URL(name,dir),"utf8"));
  }
  const admin=(q,args)=>db.query(q,args);
  for(const [label,id] of Object.entries(members)) {
    await admin("insert into auth.users values($1,$2,$3,$4)",[id,"mock-"+label+"@example.test",
      label==="pending"?null:"2026-12-13T15:00:00Z",label==="anon"]);
  }
  await admin("insert into sa_private.owners values($1)",[members.owner]);
  await admin("insert into sa_private.complimentary_directors(user_id,granted_by) values($1,$2)",[members.director,members.owner]);
  async function as(role, name) {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify(name?{sub:members[name]}:{})]);
    await db.exec("set role "+role);
  }
  const save=number=>db.query("insert into public.sa_bowler_profile(display_name,usbc_claim) values('Mock Bowler',$1)",[number]);
  const approve=(who,number)=>db.query("select public.sa_set_verified_usbc($1,$2)",[members[who],number]);
  const lookup=async (number=known,numberHash="a".repeat(64),addressHash="b".repeat(64))=>
    (await db.query(rpcResolve,[number,numberHash,addressHash])).rows[0].account;
  const expected={account_id:members.bowler,recovery_email:email};

  await t.test("confirmed email director membership does not require a bowler profile",async()=>{
    await as("authenticated","director");
    assert.equal((await db.query("select public.sa_account_info()->>'membership_kind' as kind")).rows[0].kind,"complimentary");
    assert.deepEqual((await db.query("select * from public.sa_bowler_profile")).rows,[]);
    await save("00-DIRECTOR");
    assert.equal((await db.query("select public.sa_account_info()->>'membership_kind' as kind")).rows[0].kind,"complimentary");
  });
  await t.test("self-claims are not aliases; owner verification is private and unique",async()=>{
    await as("authenticated","bowler");
    await save(known);
    await as("authenticated","other");
    await save(known);
    await assert.rejects(approve("other",known),e=>e.code==="42501");
    await as("service_role");
    assert.equal(await lookup(),null);
    await as("authenticated","owner");
    await approve("bowler",known);
    await assert.rejects(approve("other",known),e=>e.code==="23505");
    for(const [role,who] of [["anon",null],["authenticated","owner"],["authenticated","other"]]) {
      await as(role,who);
      await assert.rejects(lookup(),e=>e.code==="42501");
      await assert.rejects(db.query(rpcRecheck,[known,members.bowler,email]),e=>e.code==="42501");
    }
    await as("service_role");
    assert.deepEqual(await lookup(),expected);
  });
  await t.test("blocked number edits, unconfirmed users, and cleared aliases",async()=>{
    await as("authenticated","bowler");
    await assert.rejects(db.query("update public.sa_bowler_profile set usbc_claim='00-CHANGE'"),e=>e.code==="42501");
    await db.query("update public.sa_bowler_profile set display_name='New Display Name'");
    await db.exec("reset role");
    for(const [k,n] of [["pending","00-PENDING"],["anon","00-ANON"]]) {
      await admin("insert into public.sa_bowler_profile(user_id,display_name,usbc_claim) values($1,'Mock Bowler',$2)",[members[k],n]);
      await admin("insert into sa_private.verified_bowlers(user_id,usbc_number) values($1,$2)",[members[k],n]);
    }
    await as("service_role");
    assert.equal(await lookup("00-PENDING"),null);
    assert.equal(await lookup("00-ANON"),null);
    assert.equal((await db.query(rpcRecheck,[known,members.bowler,email])).rows[0].matches,true);
    await as("authenticated","owner");
    await approve("bowler",null);
    await as("service_role");
    assert.equal(await lookup(),null);
    assert.equal((await db.query(rpcRecheck,[known,members.bowler,email])).rows[0].matches,false);
  });
  await t.test("shared rate cap is atomic and inaccessible to web roles",async()=>{
    await db.exec("reset role");
    const consume="select sa_private.consume_usbc_login_limit($1,'number',decode($2,'hex'),2) as allowed";
    assert.equal((await db.query(consume,[100,"c".repeat(64)])).rows[0].allowed,true);
    assert.equal((await db.query(consume,[100,"c".repeat(64)])).rows[0].allowed,true);
    assert.equal((await db.query(consume,[100,"c".repeat(64)])).rows[0].allowed,false);
    await admin(`insert into sa_private.usbc_login_limits
      select floor(extract(epoch from clock_timestamp())/60)+shift,'number',decode($1,'hex'),8
        from generate_series(0,1) as series(shift)`,["c".repeat(64)]);
    await as("authenticated","owner");
    await approve("bowler",known);
    await as("service_role");
    assert.equal(await lookup(known,"c".repeat(64)),null);
    assert.deepEqual(await lookup(known,"d".repeat(64)),expected);
    await assert.rejects(db.query("select * from sa_private.usbc_login_limits"),e=>e.code==="42501");
  });
});

function request(number=known,password="mock-password",props={}) {
  return new Request(props.url||url,{method:"POST",
    headers:{"content-type":"application/json",origin:props.origin||origin,"sec-fetch-site":props.site||"same-origin"},
    body:props.body||JSON.stringify({number,password})});
}
const runtime={now:()=>0,pause:async()=>{},jitter:()=>0};
const role=()=>({clientAddress:"127.0.0.1"});
test("server uses private mapping and returns only a verified session",async()=>{
  const calls=[];
  const handler=createUsbcLoginHandler({...options, fetchImpl:async(uri,req)=>{
    calls.push([new URL(uri).pathname,req.headers,JSON.parse(req.body)]);
    if(uri.includes("resolve"))return Response.json({account_id:members.bowler,recovery_email:email});
    if(uri.includes("grant_type"))return Response.json({access_token:"mock-access",refresh_token:"mock-refresh",
      user:{id:members.bowler,email},private:"not returned"});
    if(uri.includes("still_matches"))return Response.json(true);
    throw Error("unexpected call");
  }},runtime);
  const result=await handler(request("00-test2"),role());
  assert.equal(result.headers.get("cache-control"),"no-store, max-age=0");
  assert.deepEqual(await result.json(),{ok:true,access_token:"mock-access",refresh_token:"mock-refresh"});
  assert.equal(calls[0][1].apikey,options.serverKey);
  assert.equal(calls[0][2].p_number,known);
  assert.match(calls[0][2].p_number_hash,/^[0-9a-f]{64}$/);
  assert.notEqual(calls[0][2].p_number_hash,calls[0][2].p_address_hash);
  assert.equal(calls[1][1].apikey,options.publishableKey);
  assert.deepEqual(calls[1][2],{email,password:"mock-password"});
  assert.deepEqual(calls[2][2],{p_number:known,p_account_id:members.bowler,p_recovery_email:email});
});
test("unknown, invalid, throttled, wrong-password and revoked attempts have identical denials",async()=>{
  const pauses=[];
  for(const scenario of ["unknown","invalid","throttled","wrong-password","recheck","switched","outage"]) {
    const handler=createUsbcLoginHandler({...options,fetchImpl:async uri=>{
      if(scenario==="outage") throw Error("provider details must not escape");
      if(uri.includes("resolve"))return Response.json(["unknown","throttled"].includes(scenario)?null:
        {account_id:members.bowler,recovery_email:email});
      if(uri.includes("still_matches"))return Response.json(scenario!=="recheck");
      return scenario==="wrong-password"?Response.json({error:"provider details"}, {status:400}):
        Response.json({access_token:"mock-access",refresh_token:"mock-refresh",
          user:{id:scenario==="switched"?members.other:members.bowler}});
    }},{...runtime,pause:async ms=>pauses.push(ms)});
    const response=await handler(request(scenario==="invalid"?"bad value!":known),role());
    assert.equal(response.status,401);
    assert.deepEqual(await response.json(),{ok:false,error:"Could not sign in with that number and password."});
  }
  assert.deepEqual(pauses,Array(7).fill(2050));
});
test("strict staging configuration and same-origin bounded requests",async()=>{
  assert.throws(()=>createUsbcLoginHandler({...options,supabaseUrl:"https://aupgeqambqpxmuhdmadb.supabase.co"}));
  assert.throws(()=>createUsbcLoginHandler({...options,serverKey:options.publishableKey}));
  assert.throws(()=>createUsbcLoginHandler({...options,rateKey:"too short"}));
  let calls=0;
  const handler=createUsbcLoginHandler({...options,fetchImpl:async()=>{calls++;return Response.json(null);}},runtime);
  for(const invalid of [request(known,"mock",{origin:"https://other.example.test"}),request(known,"mock",{url:url+"?a=b"}),request(known,"mock",{site:"cross-site"})]) {
    assert.equal((await handler(invalid,role())).status,404);
  }
  assert.equal((await handler(request(known,"mock",{body:"a".repeat(1030)}),role())).status,401);
  assert.equal((await handler(request(),{clientAddress:"not-trusted"})).status,401);
  assert.equal(calls,0);
});
