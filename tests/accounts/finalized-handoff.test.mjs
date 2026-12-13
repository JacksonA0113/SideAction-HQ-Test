import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import Handoff from '../../finalized-claim-evidence.js';

const id = n => '90200000-0000-4000-8000-' + String(n).padStart(12,'0');
const session = id(50), entry = id(51), second = id(52);
const actor = {owner:id(1),director:id(2),guest:id(3),other:id(4),unconfirmed:id(5)};
const context = () => ({
  sessionId:session,date:'2026-12-13T15:00:00Z',gameCount:5,issues:[],
  people:[
    {claimEntryId:entry,name:'Fictional A',scores:['180','190','200','210','220']},
    {claimEntryId:second,name:'Fictional B',scores:['0','120','130','140','150']},
  ],
  finance:{
    unknown:false,prize:3600,host:400,
    totals:{gross:4000,refund:0,paid:4000,returned:0,win:3600,paidout:3600,owed:0},
    rows:[
      ['fictional a',{claimEntryId:entry,charge:2000,refund:0,win:2400,paidout:2400,paid:2000,returned:0,balance:0,byEvent:{q:2400}}],
      ['fictional b',{claimEntryId:second,charge:2000,refund:0,win:1200,paidout:1200,paid:2000,returned:0,balance:0,byEvent:{q:1200}}],
    ],
  },
});

test('finalized editing uses the same session and entry reference, without sending a roster name', () => {
  const first = context(), a = Handoff.capture(first);
  assert.equal(a.revision,1);
  const archives = [{id:session,privateClaim:a}];
  assert.deepEqual(Handoff.verified(archives, first),a);
  assert.deepEqual(Handoff.capture(first,a),a);
  const changed = context();
  changed.people[0].scores[4] = '221';
  assert.throws(()=>Handoff.verified(archives,changed),/changed after finalization/);
  const b = Handoff.capture(changed,a);
  assert.equal(b.revision,2);
  const body = Handoff.payload(b,entry);
  assert.deepEqual(body,{
    p_session_id:session,p_entry_id:entry,p_revision:2,p_event_name:'SideAction HQ Session',
    p_event_date:'2026-12-13',p_scratch_scores:[180,190,200,210,221],p_prize_cents:2400
  });
  assert.ok(!JSON.stringify(body).includes('Fictional'));
  assert.throws(()=>Handoff.payload(b,id(53)),/verified registration/);
});

test('ambiguous IDs, incomplete scores, unsettled payouts, and malformed finalization block handoff', () => {
  const changes = [
    [s=>s.people[1].claimEntryId=entry,/ambiguous/],
    [s=>s.people[1].claimEntryId=null,/ambiguous/],
    [s=>s.people[1].name=' FICTIONAL A  ',/ambiguous/],
    [s=>s.finance.rows[1][1].claimEntryId=entry,/unique reference/],
    [s=>s.finance.rows[1][1].claimEntryId=id(81),/unique reference/],
    [s=>s.people[0].scores[4]='',/every session game/],
    [s=>s.people[0].scores[4]='301',/every session game/],
    [s=>s.finance.rows[0][1].paidout=0,/unsettled/],
    [s=>s.finance.totals.owed=200,/reconcile/],
    [s=>s.finance.rows[1][1].balance=-100,/unsettled/],
    [s=>s.finance.unknown=true,/reconcile/],
    [s=>s.issues=['Bracket not drawn'],/finalization/],
    [s=>s.sessionId='legacy-time-number',/Finalize/],
    [s=>s.tournament={mode:'tournament',format:'match',standings:[{total:1},{total:2}],matchRounds:[]},/Finish tournament/],
    [s=>s.tournament={mode:'tournament',format:'sweeper',standings:[{total:1},{total:2}],hasPrizePlan:true},/Tournament prize plans/],
  ];
  for (const [edit,err] of changes) {
    const s = context(); edit(s); assert.throws(()=>Handoff.capture(s),err);
  }
  assert.throws(()=>Handoff.verified([],context()),/Finalize/);
  const claim = Handoff.capture(context());
  assert.throws(()=>Handoff.verified([{id:session,privateClaim:claim},{id:session,privateClaim:claim}],context()),/Finalize/);
});

test('real PostgreSQL RPC scope and one private row after claiming, settling and correcting fictional guest result', async t => {
  const db = new PGlite();
  t.after(()=>db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key, email_confirmed_at timestamptz, email text, is_anonymous boolean not null default false);
    create function auth.jwt() returns jsonb language sql stable as
      $$ select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb); $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid; $$;
    grant usage on schema auth to authenticated,anon;
  `);
  const dir = new URL('../../supabase/migrations/',import.meta.url);
  for (const name of readdirSync(dir).filter(n=>n.endsWith('.sql')).sort())
    await db.exec(readFileSync(new URL(name,dir),'utf8'));
  for (const [name,uuid] of Object.entries(actor))
    await db.query('insert into auth.users(id,email_confirmed_at) values($1,$2)',[uuid,name==='unconfirmed'?null:'2026-12-01T10:00:00Z']);
  await db.query('insert into sa_private.owners values ($1)',[actor.owner]);
  await db.query('insert into sa_private.complimentary_directors(user_id,granted_by) values ($1,$2)',[actor.director,actor.owner]);
  for (const a of [actor.guest,actor.other])
    await db.query("insert into public.sa_bowler_profile(user_id,display_name,usbc_claim) values ($1,'Fictitious','TEST-ONLY')",[a]);

  const as = async name => {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claims',$1,false)",[name?JSON.stringify({sub:actor[name]}):'{}']);
    await db.exec(name?'set role authenticated':'set role anon');
  };
  const issue = async payload =>
    (await db.query('select public.sa_prepare_finalized_bowler_result($1,$2,$3,$4,$5,$6,$7) as r',Object.values(payload))).rows[0].r;
  const claim = async code =>
    (await db.query('select public.sa_claim_bowler_result($1) as r',[code])).rows[0].r;
  const history = async () => (await db.query('select event_name,event_date::text as event_date,scratch_scores,prize_cents from public.sa_my_bowler_history()')).rows;
  const denies = e=>e.code==='42501';

  const first = Handoff.capture(context()), body = Handoff.payload(first,entry);
  for(const a of [null,'unconfirmed','guest']) {
    await as(a);
    await assert.rejects(issue(body),denies);
  }
  await as('director');
  await assert.rejects(issue({...body,p_prize_cents:null}),e=>e.code==='22023');
  await assert.rejects(issue({...body,p_scratch_scores:[301]}),e=>e.code==='22023');
  const receipt = await issue(body);
  assert.equal(receipt.status,'ready');
  assert.match(receipt.code,/^[0-9a-f-]{36}$/);
  await assert.rejects(db.query('select * from sa_private.finalized_claim_session_owners'),denies);
  await as('owner');
  await assert.rejects(issue({...body,p_entry_id:second}),denies);
  await assert.rejects(db.query("select public.sa_prepare_bowler_result($1,$2,$3,$4,$5,$6)",
    ['finalized:'+session,entry,'Manual override','2026-12-13',[100],0]),e=>e.code==='23514');
  await as('guest');
  assert.equal(await claim(receipt.code),true);
  assert.equal(await claim(receipt.code),false);
  assert.deepEqual(await history(),[{
    event_name:'SideAction HQ Session',event_date:'2026-12-13',scratch_scores:[180,190,200,210,220],prize_cents:2400
  }]);

  const correction = context();
  correction.people[0].scores[4] = '225';
  correction.finance.rows.forEach(([,r],i)=>{
    r.win = r.paidout = i===0?1200:2400;
    r.byEvent.q = r.win;
  });
  const amended = Handoff.payload(Handoff.capture(correction,first),entry);
  await as('director');
  await assert.rejects(issue({...amended,p_revision:1}),e=>e.code==='22023');
  assert.deepEqual(await issue(amended),{status:'updated'});
  await assert.rejects(issue(body),e=>e.code==='22023');
  await as('other');
  assert.deepEqual(await history(),[]);
  await as('guest');
  const privateRows = await history();
  assert.equal(privateRows.length,1);
  assert.equal(privateRows[0].prize_cents,1200);
  assert.deepEqual(privateRows[0].scratch_scores,[180,190,200,210,225]);
  assert.deepEqual(Object.keys(privateRows[0]).sort(),['event_date','event_name','prize_cents','scratch_scores']);
});
