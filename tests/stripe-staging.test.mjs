import {strict as assert} from 'node:assert';
import {createHmac, timingSafeEqual} from 'node:crypto';
import test from 'node:test';
import {createStagingBilling} from '../stripe-staging.mjs';

const NOW = 1_800_000_000;
const USER = '11111111-1111-4111-8111-111111111111';
const ATTEMPT = '22222222-2222-4222-8222-222222222222';
const SITE = 'https://staging.example.com';
const CFG = {
  mode:'staging', origin:SITE, secretKey:'sk_test_mock', webhookSecret:'whsec_mock',
  priceIds:{monthly:'price_mockMonth',annual:'price_mockYear'},
};
const SESSION = 'cs_test_mockSession';
const SUB = 'sub_mockSubscription';
const URL = 'https://checkout.stripe.com/c/pay/' + SESSION;
const hash = (timestamp, raw, secret = CFG.webhookSecret) =>
  createHmac('sha256', secret).update(timestamp + '.').update(raw).digest('hex');

function harness({planStatus, confirmed = true, eligible = true, trialEligible = true, mutatePrice, mutateSession} = {}) {
  const calls = {auth:[],checkouts:[],billingAccess:[],retrievals:[]};
  let entry;
  let providerStatus = 'trialing';
  let committedEventIds = new Set();
  const price = id => ({
    id, livemode:false, active:true, type:'recurring', currency:'usd',
    unit_amount:id === CFG.priceIds.annual ? 9900 : 1000,
    recurring:{interval:id === CFG.priceIds.annual ? 'year' : 'month', interval_count:1, usage_type:'licensed'},
  });
  const acquire = plan => ({kind:'reserved',id:ATTEMPT,plan,expiresAt:NOW+7200,trialEligible});
  const store = {
    async reserveCheckout({userId,plan}) {
      assert.equal(userId, USER);
      if (planStatus) return {kind:planStatus};
      if (entry) {
        if (entry.kind === 'ready' && entry.plan === plan) return entry;
        return {kind:'pending'};
      }
      entry = acquire(plan);
      return entry;
    },
    async rememberCheckout({userId,attemptId,sessionId,url}) {
      assert.equal(userId, USER);
      assert.equal(attemptId, ATTEMPT);
      entry = {...entry,kind:'ready',sessionId,url};
    },
    async applySubscriptionEvent({attemptId,eventId,subscriptionId}, readCurrent) {
      assert.equal(attemptId, ATTEMPT);
      assert.equal(subscriptionId,SUB);
      if (committedEventIds.has(eventId)) return;
      if (!entry || entry.kind !== 'ready') throw Error('unbound');
      const access = await readCurrent(entry);
      calls.billingAccess.push(access);
      committedEventIds.add(eventId);
    },
  };
  const provider = {
    prices:{retrieve:async id => ({...price(id), ...mutatePrice})},
    checkout:{sessions:{
      create:async (args,opts) => {
        calls.checkouts.push({args,opts});
        return {id:SESSION, livemode:false, mode:'subscription',status:'open',
          url:URL, expires_at:args.expires_at, client_reference_id:args.client_reference_id, ...mutateSession};
      },
      retrieve:async id => ({id,livemode:false,status:'complete',mode:'subscription',client_reference_id:ATTEMPT,subscription:SUB}),
    }},
    subscriptions:{retrieve:async id => {
      calls.retrievals.push(id);
      return {id,livemode:false,status:providerStatus,metadata:{sideaction_attempt:ATTEMPT},
        trial_start:NOW - 100,trial_end:NOW + 14 * 86400,
        items:{has_more:false,data:[{quantity:1,current_period_end:NOW + 30 * 86400,
          price:price(CFG.priceIds[entry.plan])}]}};
    }},
    webhooks:{constructEventAsync:async (raw,signature,secret,tolerance) => {
      assert.ok(Buffer.isBuffer(raw), 'Adapter must preserve raw webhook body');
      assert.equal(tolerance, 300);
      const received = Object.fromEntries(signature.split(',').map(x=>x.split('=')));
      if (Math.abs(Number(received.t)-NOW)>tolerance) throw Error('too old');
      const h = Buffer.from(hash(received.t, raw, secret),'hex');
      const actual = Buffer.from(received.v1 || '', 'hex');
      if (h.length !== actual.length || !timingSafeEqual(h, actual)) throw Error('unverified');
      return JSON.parse(raw.toString('utf8'));
    }},
  };
  const opts = {config:CFG,createStripe:key=>{
    assert.equal(key,CFG.secretKey); return provider;
  }, authenticate:async bearer => {
    calls.auth.push(bearer);
    return {id:USER,confirmed,directorEligible:eligible};
  }, store, now:()=>NOW*1000};
  return {opts,calls,api:createStagingBilling(opts),setProviderStatus:v=>{providerStatus=v;}};
}

function request(data, {origin = SITE, bearer = 'test_session_verifiable_locally'} = {}) {
  return new Request(SITE+'/checkout', {method:'POST',
    headers:{Origin:origin,'Content-Type':'application/json',...(bearer?{Authorization:'Bearer '+bearer}:{})},
    body:JSON.stringify(data)});
}
function notice(overrides={}) {
  return {id:'evt_mockFirst',type:'customer.subscription.updated',livemode:false,
    data:{object:{id:SUB,object:'subscription',livemode:false,status:'trialing', metadata:{sideaction_attempt:ATTEMPT}}},
    ...overrides};
}
function webhook(notification, {invalidSignature=false, time=NOW}={}) {
  const data = JSON.stringify(notification, null, 2);
  return new Request(SITE+'/webhook',{method:'POST',body:data,
    headers:{'Stripe-Signature':'t='+time+',v1='+hash(time, data, invalidSignature?'whsec_wrong':undefined)}});
}

test('requires sandbox config and a complete trusted integration', () => {
  const {opts} = harness();
  assert.throws(()=>createStagingBilling({...opts,config:{...CFG,secretKey:'sk_live_notAllowed'}}), /disabled/);
  assert.throws(()=>createStagingBilling({...opts,config:{...CFG,mode:'production'}}), /disabled/);
  assert.throws(()=>createStagingBilling({...opts,store:{}}), /disabled/);
});
test('no sign-in, wrong origin, unconfirmed account or ineligible director cannot start checkout', async () => {
  const {api,calls} = harness();
  assert.equal((await api.checkout(request({plan:'monthly'},{bearer:null}))).status,401);
  assert.equal((await api.checkout(request({plan:'monthly'},{origin:'https://other.example.com'}))).status,403);
  assert.equal((await harness({confirmed:false}).api.checkout(request({plan:'monthly'}))).status,401);
  assert.equal((await harness({eligible:false}).api.checkout(request({plan:'monthly'}))).status,403);
  assert.equal(calls.checkouts.length,0);
});
test('server picks the exact monthly price and 14-day trial; retries share the same session', async () => {
  const {api,calls} = harness();
  const rsp = await api.checkout(request({plan:'monthly'}));
  assert.deepEqual(await rsp.json(),{status:'checkout',url:URL});
  assert.equal((await api.checkout(request({plan:'monthly'}))).status,200);
  assert.equal((await api.checkout(request({plan:'annual'}))).status,409);
  assert.equal(calls.checkouts.length,1);
  const [{args,opts}] = calls.checkouts;
  assert.deepEqual(args.line_items,[{price:'price_mockMonth',quantity:1}]);
  assert.equal(args.subscription_data.trial_period_days,14);
  assert.equal(opts.idempotencyKey,'sideaction-staging-'+ATTEMPT);
  assert.equal(args.success_url,SITE+'/accounts.html?billing=returned');
});
test('exact annual amount; trial disabled once previously consumed', async () => {
  const {api,calls} = harness({trialEligible:false});
  assert.equal((await api.checkout(request({plan:'annual'}))).status,200);
  assert.deepEqual(calls.checkouts[0].args.line_items,[{price:'price_mockYear',quantity:1}]);
  assert.equal(Object.hasOwn(calls.checkouts[0].args.subscription_data,'trial_period_days'),false);
});
test('concurrent requests and duplicate plans do not create extra provider sessions', async () => {
  const {api,calls} = harness();
  const replies = await Promise.all([api.checkout(request({plan:'monthly'})),api.checkout(request({plan:'monthly'}))]);
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,409]);
  assert.equal(calls.checkouts.length,1);
});
test('comp/owner never reaches Stripe and an existing membership never starts a second checkout', async () => {
  const complimentary = harness({planStatus:'exempt'});
  const rsp = await complimentary.api.checkout(request({plan:'monthly'}));
  assert.deepEqual(await rsp.json(),{status:'included',paymentRequired:false});
  assert.equal(complimentary.calls.checkouts.length,0);
  const active = harness({planStatus:'active'});
  assert.equal((await active.api.checkout(request({plan:'monthly'}))).status,409);
  assert.equal(active.calls.checkouts.length,0);
});
test('invalid plan, client-specified amount or Stripe price mismatch never creates a session', async () => {
  const {api,calls} = harness();
  assert.equal((await api.checkout(request({plan:'free'}))).status,400);
  assert.equal((await api.checkout(request({plan:'monthly',amount:1}))).status,400);
  assert.equal(calls.checkouts.length,0);
  for (const wrong of [{unit_amount:999}, {livemode:true}, {currency:'eur'}]) {
    const h = harness({mutatePrice:wrong});
    assert.equal((await h.api.checkout(request({plan:'monthly'}))).status,503);
    assert.equal(h.calls.checkouts.length,0);
  }
});
test('webhook verifies raw signature and blocks live, old, and unbound updates', async () => {
  const {api,calls} = harness();
  assert.equal((await api.webhook(webhook(notice(),{invalidSignature:true}))).status,400);
  assert.equal((await api.webhook(webhook(notice(),{time:NOW-301}))).status,400);
  assert.equal((await api.webhook(webhook(notice({livemode:true})))).status,400);
  assert.equal((await api.webhook(webhook(notice()))).status,503);
  assert.equal(calls.billingAccess.length,0);
});
test('signed retry deduplicates, and old delivery reconciles current cancellation, not stale activation', async () => {
  const h = harness();
  assert.equal((await h.api.checkout(request({plan:'annual'}))).status,200);
  assert.equal((await h.api.webhook(webhook(notice()))).status,200);
  assert.equal((await h.api.webhook(webhook(notice()))).status,200);
  assert.deepEqual(h.calls.billingAccess,[{state:'trialing',
    expiresAt:new Date((NOW+14*86400)*1000).toISOString(),trialStarted:true}]);
  h.setProviderStatus('canceled');
  // A previously unseen delivery carries a stale trialing snapshot.
  assert.equal((await h.api.webhook(webhook(notice({id:'evt_mockOld'})))).status,200);
  assert.equal(h.calls.billingAccess.at(-1).state,'inactive');
  assert.deepEqual(h.calls.retrievals,[SUB,SUB]);
});
