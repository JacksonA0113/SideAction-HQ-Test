import assert from "node:assert/strict";
import {test} from "node:test";
import {createHash} from "node:crypto";
import {readdirSync,readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import {BOWLER_SIGNUP_PATH,createBowlerSignupHandler} from "../../server/bowler-signup.mjs";

const H = value=>createHash("sha256").update(value).digest("hex");
const d1 = "0".repeat(64), d2 = "f".repeat(64);
const origin="http://localhost:8080", api="http://localhost:54321";
const email="rehearsal@sideaction.example", name="Fictional Rehearsal Bowler", number="123-TEST";
const input={email,fullName:name,usbc:number};
test("the four-field flow issues an opaque Auth marker and sends no password to the profile service", async ()=>{
  const records=[];
  const service=createBowlerSignupHandler({origin,supabaseUrl:api,publishableKey:"sb_publishable_example",serverKey:"sb_secret_example",
    rateKey:"a-test-only-signup-rate-key-at-least-32",fetchImpl:async (url,options)=>{
      records.push({url,data:JSON.parse(options.body)});
      return Response.json(true);
    }});
  const make=(data,site=origin)=>new Request(origin+BOWLER_SIGNUP_PATH,{method:"POST",
    headers:{Origin:site,"Content-Type":"application/json"},body:JSON.stringify(data)});
  assert.equal((await service(make({...input,password:"Must not leave Auth"}),{clientAddress:"127.0.0.1"})).status,400);
  assert.equal((await service(make({...input,fullName:""}),{clientAddress:"127.0.0.1"})).status,400);
  assert.equal((await service(make({...input,usbc:"bad/number"}),{clientAddress:"127.0.0.1"})).status,400);
  assert.equal((await service(make(input,"http://localhost:1999"),{clientAddress:"127.0.0.1"})).status,404);
  assert.equal(records.length,0);
  const res=await service(make({...input,email:email.toUpperCase(),usbc:"123-test"}),{clientAddress:"127.0.0.1"});
  assert.equal(res.status,202);
  const body=await res.json(), r=records[0];
  assert.deepEqual(Object.keys(body),["ok","draft"]);
  assert.ok(/^[0-9a-f]{64}$/.test(body.draft));
  assert.equal(r.url,api+"/rest/v1/rpc/sa_prepare_bowler_signup");
  assert.equal(r.data.p_draft_hash,H(body.draft));
  assert.equal(r.data.p_email_hash,H(email));
  assert.equal(r.data.p_usbc,number);
  assert.equal(r.data.p_full_name,name);
  assert.ok(!JSON.stringify(r).includes(email));
});

test("only the correct confirmed email consumes a private draft, once", async t=>{
  const db=new PGlite(); t.after(()=>db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role; create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz,
       is_anonymous boolean not null default false, raw_user_meta_data jsonb);
    create function auth.jwt() returns jsonb language sql as $$
      select current_setting('request.jwt.claims',true)::jsonb;
    $$;
    create function auth.uid() returns uuid language sql as $$ select (auth.jwt()->>'sub')::uuid; $$;
    grant usage on schema auth to authenticated, anon;
  `);
  const files=new URL("../../supabase/migrations/",import.meta.url);
  for(const p of readdirSync(files).filter(s=>s.endsWith(".sql")).sort()) await db.exec(readFileSync(new URL(p,files),"utf8"));
  const prepare = (n,e)=>db.query("select public.sa_prepare_bowler_signup($1,$2,$3,$4,$5,$6,$7) as ok",
    [H(n),H(e),name,number,H("g"),H("a"),H("e")]);
  await db.exec("set role anon");
  await assert.rejects(prepare(d1,email),e=>e.code==="42501");
  await db.exec("reset role;set role service_role");
  assert.equal((await prepare(d1,email)).rows[0].ok,true);
  assert.equal((await prepare(d2,email)).rows[0].ok,true);
  await assert.rejects(db.query("select * from sa_private.bowler_signup_drafts"),e=>e.code==="42501");
  await db.exec("reset role");
  const add=(id,e,nonce)=>db.query("insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,$3)",
    [id,e,JSON.stringify({sa_bowler_signup_draft:nonce})]);
  const confirm=id=>db.query("update auth.users set email_confirmed_at=now() where id=$1",[id]);
  const id=i=>"123abc00-0000-4000-8000-"+String(i).padStart(12,"0");
  await add(id(1),email,d1);
  await add(id(2),"other@sideaction.example",d1);
  await add(id(3),email,d2);
  await db.query("update sa_private.bowler_signup_drafts set expires_at=now()-interval '1 hour' where draft_hash=$1",[H(d2)]);
  assert.equal((await db.query("select count(*)::int as n from public.sa_bowler_profile")).rows[0].n,0);
  await confirm(id(2)); await confirm(id(3));
  assert.equal((await db.query("select count(*)::int as n from public.sa_bowler_profile")).rows[0].n,0);
  await confirm(id(1));
  assert.deepEqual((await db.query("select user_id, display_name, usbc_claim from public.sa_bowler_profile")).rows,
    [{user_id:id(1),display_name:name,usbc_claim:number}]);
  assert.equal((await db.query("select count(*)::int as n from sa_private.verified_bowlers")).rows[0].n,0);
  assert.equal((await db.query("select count(*)::int as n from sa_private.bowler_signup_drafts where draft_hash=$1",[H(d1)])).rows[0].n,0);
  await confirm(id(1));
  assert.equal((await db.query("select count(*)::int as n from public.sa_bowler_profile")).rows[0].n,1);
});
