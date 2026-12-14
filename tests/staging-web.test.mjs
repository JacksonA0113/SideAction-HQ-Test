import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {test} from "node:test";
import {createStagingServer} from "../server/staging-web.mjs";

const publishable = "sb_publishable_test-fixture", service = "sb_secret_stage-fixture";
const rateKey = "fictional fixture key for staging launch only";
const accountId = "61c8d4a2-bdab-4c39-ae8b-a87a0f371373";
const stageBase = "https://fictionalstageref.supabase.co";
const specimenEmail = "test-bowler@example.invalid";
const routes = [];
function expectBackend(url, options) {
  routes.push({url,options});
  const path = new URL(url).pathname;
  const body = JSON.parse(options.body);
  if (path.endsWith("sa_prepare_bowler_signup")) {
    assert.equal(options.headers.apikey,service);
    assert.match(body.p_email_hash,/^[a-f0-9]{64}$/);
    assert.equal(body.p_full_name,"Sample Bowler");
    assert.equal(body.p_usbc,"FICTIONAL-22");
    assert.equal(options.redirect,"error");
    assert.equal(body.p_email,undefined);
    assert.equal(body.p_password,undefined);
    return Response.json(true);
  }
  if (path.endsWith("sa_resolve_usbc_login")) {
    assert.equal(options.headers.apikey,service);
    return Response.json({account_id:accountId,recovery_email:specimenEmail});
  }
  if (path.endsWith("/token")) {
    assert.equal(options.headers.apikey,publishable);
    assert.equal(body.email,specimenEmail);
    assert.equal(body.password,"fixture-password");
    return Response.json({access_token:"fake-access",refresh_token:"fake-refresh",user:{id:accountId,email:specimenEmail}});
  }
  if (path.endsWith("sa_usbc_login_still_matches")) {
    assert.equal(options.headers.apikey,service);
    return Response.json(true);
  }
  throw Error("Unexpected staging route");
}
test("the existing live Supabase project cannot start the staging host", () => {
  assert.throws(()=>createStagingServer({origin:"https://staging.example.invalid",
    supabaseUrl:"https://aupgeqambqpxmuhdmadb.supabase.co",publishableKey:publishable,
    serverKey:service,rateKey}),/isolated review/);
});
test("same-origin stage routes use real pages and expose only browser configuration", async t => {
  const reserve = createServer().listen(0,"127.0.0.1");
  await once(reserve,"listening");
  const {port} = reserve.address(), origin = "http://127.0.0.1:"+port;
  await new Promise(resolve=>reserve.close(resolve));
  const server = createStagingServer({origin,supabaseUrl:stageBase,publishableKey:publishable,
    serverKey:service,rateKey,fetchImpl:expectBackend},{enableEventBoards:true});
  server.listen(port,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>server.close());
  const get = path => fetch(origin+path);
  const post = (path,data,source=origin) => fetch(origin+path,{method:"POST",
    headers:{Origin:source,"Sec-Fetch-Site":source===origin?"same-origin":"cross-site","Content-Type":"application/json"},
    body:JSON.stringify(data)});
  const form = await get("/accounts.html");
  assert.equal(form.status,200);
  assert.match(await form.text(), /bowler-signup-form/);
  const reply = await get("/accounts-staging-config.mjs");
  assert.equal(reply.headers.get("cache-control"),"no-store");
  const publicBody = await reply.text();
  assert.equal(publicBody.includes(service),false);
  assert.equal(publicBody.includes(rateKey),false);
  const {default:config} = await import("data:text/javascript,"+encodeURIComponent(publicBody));
  assert.equal(config.supabaseUrl,stageBase);
  assert.equal(config.supabasePublishableKey,publishable);
  assert.equal(config.enableBowlerSignup,true);
  assert.equal(config.enableUsbcSignIn,true);
  assert.equal(config.enableEventBoards,true);
  for (const path of ["/cloud.js","/host.js","/server/bowler-signup.mjs","/.git/config"])
    assert.equal((await get(path)).status,404);
  const signup="/api/sideaction/bowler-signup", fields={email:specimenEmail,fullName:"Sample Bowler",usbc:"FICTIONAL-22"};
  assert.equal((await post(signup,fields,"https://some-other-origin.example.invalid")).status,404);
  assert.deepEqual(routes,[]);
  const signed = await post(signup,fields);
  assert.equal(signed.status,202);
  assert.match((await signed.json()).draft,/^[a-f0-9]{64}$/);
  const login = await post("/api/sideaction/usbc-sign-in",{number:"FICTIONAL-22",password:"fixture-password"});
  assert.equal(login.status,200);
  assert.deepEqual(await login.json(),{ok:true,access_token:"fake-access",refresh_token:"fake-refresh"});
  assert.equal(routes.length,4);
  assert.ok(routes.every(r=>r.url.startsWith(stageBase+"/")));
});
