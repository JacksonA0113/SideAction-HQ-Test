/**
 * SideAction HQ Stripe sandbox adapter. Not a deployed endpoint.
 *
 * createStripe must construct the official Stripe server SDK from the provided
 * test key. authenticate must validate a Supabase bearer token server-side.
 * Store contracts and production prerequisites are in stripe-staging.md.
 */
import {Buffer} from 'node:buffer';

const PLANS = Object.freeze({
  monthly: {cents: 1000, interval: 'month'},
  annual: {cents: 9900, interval: 'year'},
});
const EVENT_TYPES = new Set([
  'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted',
  'customer.subscription.paused', 'customer.subscription.resumed',
]);
const token = (value, prefix) => typeof value === 'string' &&
  value.startsWith(prefix) && /^[A-Za-z0-9_]{5,190}$/.test(value) && value.length > prefix.length;
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const json = (status, body) => Response.json(body, {status, headers:{'Cache-Control':'no-store'}});
const epoch = value => Number.isSafeInteger(value) && value > 0 && value < 4_102_444_800;
const ownPlan = value => typeof value === 'string' && Object.hasOwn(PLANS, value);

async function bytes(req, limit) {
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  let size = 0;
  const chunks = [];
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) return Buffer.concat(chunks);
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new RangeError('Request too large');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
}

function checkoutUrl(raw, id) {
  const u = new URL(raw);
  if (u.origin !== 'https://checkout.stripe.com' || u.username || u.password ||
      !u.pathname.split('/').includes(id)) throw Error('Unexpected Stripe checkout URL');
  return u.href;
}

export function createStagingBilling({config, createStripe, authenticate, store, now = () => Date.now()}) {
  if (config?.mode !== 'staging' || !token(config.secretKey, 'sk_test_') ||
      !token(config.webhookSecret, 'whsec_') || typeof createStripe !== 'function' ||
      typeof authenticate !== 'function' ||
      !['reserveCheckout','rememberCheckout','applySubscriptionEvent'].every(k => typeof store?.[k] === 'function')) {
    throw Error('Stripe billing is disabled without complete staging configuration');
  }
  const prices = {...config.priceIds};
  if (!Object.keys(PLANS).every(k => token(prices[k], 'price_')) || prices.monthly === prices.annual) {
    throw Error('Two distinct Stripe sandbox price IDs are required');
  }
  const origin = new URL(config.origin);
  if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/' || origin.username || origin.password) {
    throw Error('A fixed HTTPS staging origin is required');
  }
  const stripe = createStripe(config.secretKey);
  const signingSecret = config.webhookSecret;
  const disabled = () => json(503, {error:'Sandbox checkout is unavailable'});

  async function checkout(req) {
    if (req.method !== 'POST') return json(405, {error:'Use POST'});
    if (req.headers.get('Origin') !== origin.origin) return json(403, {error:'Origin not allowed'});
    const bearer = req.headers.get('Authorization');
    if (!/^Bearer [A-Za-z0-9._-]{20,8192}$/.test(bearer || '')) {
      return json(401, {error:'Sign in before continuing'});
    }
    let subject;
    try { subject = await authenticate(bearer.slice(7)); } catch { return disabled(); }
    if (!uuid(subject?.id) || subject.confirmed !== true) {
      return json(401, {error:'Sign in with a confirmed account'});
    }
    if (subject.directorEligible !== true) return json(403, {error:'Director checkout is not enabled for this account'});
    let plan;
    try {
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers.get('Content-Type') || '')) throw Error();
      const body = JSON.parse((await bytes(req, 1024)).toString('utf8'));
      if (Object.keys(body).length !== 1 || !ownPlan(body.plan)) throw Error();
      plan = body.plan;
    } catch { return json(400, {error:'Choose a supported director plan'}); }

    try {
      // Atomically checks effective membership and enforces one open attempt per account.
      const attempt = await store.reserveCheckout({userId:subject.id, plan, nowMs:now()});
      if (attempt?.kind === 'exempt') return json(200, {status:'included', paymentRequired:false});
      if (attempt?.kind === 'active') return json(409, {error:'A director membership is already active'});
      if (attempt?.kind === 'pending') return json(409, {error:'A checkout attempt is already in progress'});
      if (!uuid(attempt?.id) || attempt.plan !== plan || !epoch(attempt.expiresAt)) return disabled();
      const time = Math.floor(now() / 1000);
      if (attempt.expiresAt <= time || attempt.expiresAt > time + 23 * 3600) return disabled();
      if (attempt.kind === 'ready' && token(attempt.sessionId, 'cs_test_')) {
        return json(200, {status:'checkout', url:checkoutUrl(attempt.url, attempt.sessionId)});
      }
      if (attempt.kind !== 'reserved' || typeof attempt.trialEligible !== 'boolean' ||
          attempt.expiresAt < time + 30 * 60) return disabled();

      const price = await stripe.prices.retrieve(prices[plan]);
      if (price.id !== prices[plan] || price.livemode !== false || price.active !== true ||
          price.currency !== 'usd' || price.unit_amount !== PLANS[plan].cents ||
          price.type !== 'recurring' || price.recurring?.interval !== PLANS[plan].interval ||
          price.recurring?.interval_count !== 1 || price.recurring?.usage_type !== 'licensed') return disabled();

      const session = await stripe.checkout.sessions.create({
        mode:'subscription', line_items:[{price:price.id,quantity:1}],
        client_reference_id:attempt.id, adaptive_pricing:{enabled:false},
        expires_at:attempt.expiresAt,
        success_url:origin.origin + '/accounts.html?billing=returned',
        cancel_url:origin.origin + '/accounts.html?billing=cancelled',
        payment_method_collection:'always',
        subscription_data:{
          metadata:{sideaction_attempt:attempt.id},
          ...(attempt.trialEligible ? {trial_period_days:14} : {}),
        },
      }, {idempotencyKey:'sideaction-staging-' + attempt.id});
      if (session.livemode !== false || !token(session.id, 'cs_test_') ||
          session.status !== 'open' || session.mode !== 'subscription' ||
          session.client_reference_id !== attempt.id || session.expires_at !== attempt.expiresAt) return disabled();
      const url = checkoutUrl(session.url, session.id);
      await store.rememberCheckout({userId:subject.id, attemptId:attempt.id, sessionId:session.id, url});
      return json(200, {status:'checkout', url});
    } catch { return disabled(); }
  }

  async function webhook(req) {
    if (req.method !== 'POST') return json(405, {error:'Use POST'});
    const signature = req.headers.get('Stripe-Signature');
    if (!signature || signature.length > 2048) return json(400, {error:'Missing signature'});
    let event;
    try {
      const body = await bytes(req, 262144);
      event = await stripe.webhooks.constructEventAsync(body, signature, signingSecret, 300);
    } catch { return json(400, {error:'Invalid webhook'}); }
    if (event.livemode !== false || !token(event.id, 'evt_')) return json(400, {error:'Not a sandbox event'});
    if (!EVENT_TYPES.has(event.type)) return json(200, {received:true});
    const notice = event.data?.object;
    if (notice?.object !== 'subscription' || notice.livemode !== false ||
        !token(notice.id, 'sub_')) return json(400, {error:'Not a sandbox subscription'});
    const attemptId = notice.metadata?.sideaction_attempt;
    if (!uuid(attemptId)) return json(200, {received:true}); // Other sandbox products are not ours.
    try {
      // The repository serializes reconciliation by attempt, deduplicates
      // delivery, and invokes this callback only for a bound checkout.
      await store.applySubscriptionEvent({attemptId,eventId:event.id,subscriptionId:notice.id},
        async binding => {
          if (!token(binding.sessionId,'cs_test_') || !ownPlan(binding.plan)) throw Error('Missing sandbox binding');
          const checkout = await stripe.checkout.sessions.retrieve(binding.sessionId);
          if (checkout.livemode !== false || checkout.id !== binding.sessionId ||
              checkout.status !== 'complete' || checkout.client_reference_id !== attemptId ||
              checkout.mode !== 'subscription' || checkout.subscription !== notice.id) {
            throw Error('Checkout not yet bound to subscription');
          }
          const sub = await stripe.subscriptions.retrieve(notice.id);
          const items = sub.items?.data;
          if (sub.livemode !== false || sub.id !== notice.id || sub.metadata?.sideaction_attempt !== attemptId ||
              sub.items?.has_more !== false || items?.length !== 1 ||
              items[0].price?.id !== prices[binding.plan] || items[0].price?.livemode !== false || items[0].quantity !== 1) {
            throw Error('Subscription does not match the sandbox plan');
          }
          for (const active of ['active','trialing']) if (sub.status === active) {
            const expiry = active === 'trialing' ? sub.trial_end : items[0].current_period_end;
            if (epoch(expiry) && expiry > Math.floor(now() / 1000)) {
              return {state:active, expiresAt:new Date(expiry * 1000).toISOString(),
                trialStarted:epoch(sub.trial_start)};
            }
          }
          return {state:'inactive', expiresAt:new Date(now()).toISOString(), trialStarted:epoch(sub.trial_start)};
        });
      return json(200, {received:true});
    } catch { return json(503, {error:'Sandbox subscription reconciliation pending'}); }
  }

  return Object.freeze({checkout, webhook});
}
