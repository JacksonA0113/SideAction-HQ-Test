import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {eventBoardLink,projectEventBoard,isEventBoardId} from '../../event-boards.mjs';

const people = [{name:'Fictional A', scores:['210','0',''], entries:['Handicap Brackets'],email:'test@example.invalid',claimCode:'do-not-export'},
  {name:'Fictional B', scores:['195'], entries:['Handicap Brackets'], usbc:'TEST-111'}];
const source = {people,events:{'Handicap Brackets':{brackets:[[[{a:people[0].name,b:people[1].name,sa:'210',sb:'195',ha:225,hb:235,w:people[1].name,split:false,private:'never publish'}],[],[]]]}},
  history:[{people:[{id:'private id'}]}], payoutLedger:[{amount:100}], tournament:{
    name:'Fictional tournament', format:'match', scoring:'handicap', qualifyingGames:5,
    standings:[{name:people[0].name,place:1,scores:[210,0],total:225,scratch:210}],
    matchRounds:[[{a:people[0].name,b:null,scoreA:225,scoreB:null,winner:people[0].name,bye:true}]],
    payouts:[{name:people[0].name,amount:2550}]
  }};
const sampleA=projectEventBoard('Review Event A',source);
const sampleB=projectEventBoard('Review Event B',{people:[{name:'Fictional C',scores:[220]}],events:{}});

test('public projection preserves only intended current event data',()=>{
  assert.deepEqual(sampleA.people[0].scores,[210,0,null]);
  assert.equal(sampleA.events['Handicap Brackets'].brackets[0][0][0].hb,235);
  assert.deepEqual(Object.keys(sampleA.tournament),['name','format','scoring','qualifyingGames','standings','matchRounds']);
  assert.doesNotMatch(JSON.stringify(sampleA),/history|claim|private|example\.invalid|payout|usbc|TEST-111/i);
  assert.throws(()=>projectEventBoard('test@example.invalid',source),/public display/);
  assert.equal(eventBoardLink('da804677-90b0-4db6-babe-184691d0d33c','https://bowling.example/old/index.html'),
    'https://bowling.example/old/results.html?board=da804677-90b0-4db6-babe-184691d0d33c');
});

test('same event reference for two directors never crosses their public board ownership',async t=>{
  const db=new PGlite();t.after(()=>db.close());
  const actor = {
    owner:'e1120000-0000-4000-8000-000000000001',
    b:'e1120000-0000-4000-8000-000000000002',
    bowler:'e1120000-0000-4000-8000-000000000003',
    pending:'e1120000-0000-4000-8000-000000000004'
  };
  const sameSession='e1120000-0000-4000-8000-000000000005';
  const freshSession='e1120000-0000-4000-8000-000000000006';
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
    create function auth.jwt() returns jsonb language sql stable
      as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb); $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid; $$;
    grant usage on schema auth to authenticated, anon;
  `);
  const dir = new URL('../../supabase/migrations/',import.meta.url);
  for (const name of readdirSync(dir).sort()) {
    if (/(sideaction_accounts_memberships|isolated_event_boards)\.sql$/.test(name))
      await db.exec(readFileSync(new URL(name,dir),'utf8'));
  }
  for (const [name, id] of Object.entries(actor))
    await db.query('insert into auth.users values ($1,$2,$3)',[id,name+'@fictional.invalid',name==='pending'?null:'2026-12-01T00:00:00Z']);
  await db.query('insert into sa_private.owners values ($1)',[actor.owner]);
  await db.query('insert into sa_private.complimentary_directors(user_id,granted_by) values($1,$2)',[actor.b,actor.owner]);
  async function as(user, role=user?'authenticated':'anon', extra={}) {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:user,...extra})]);
    await db.exec('set role ' + role);
  }
  const publish=(session,payload)=>db.query('select public.sa_publish_event_board($1,$2::jsonb) as id',[session,JSON.stringify(payload)]).then(r=>r.rows[0].id);
  const read=(id)=>db.query('select public.sa_read_event_board($1) as board',[id]).then(r=>r.rows[0].board);
  const deny=(p,code='42501')=>assert.rejects(p,error=>error.code===code);

  await as(undefined); await deny(publish(sameSession,sampleA));
  for(const user of [actor.bowler,actor.pending]) {await as(user); await deny(publish(sameSession,sampleA));}
  await as(actor.owner,'authenticated',{is_anonymous:true}); await deny(publish(sameSession,sampleA));
  await as(actor.owner);
  const idA=await publish(sameSession,sampleA); assert.ok(isEventBoardId(idA));
  await deny(publish(sameSession,{...sampleA,claimCode:'not public'}),'22023');
  await deny(publish(sameSession,{...sampleA,tournament:{...sampleA.tournament,payouts:[{amount:123}]}}),'22023');
  await deny(publish(sameSession,{...sampleA,people:[{name:people[0].name,scores:[{email:'test@example.invalid'}]}]}),'22023');
  await deny(publish(sameSession,{...sampleA,people:[{name:people[0].name,scores:[500]}]}),'22023');
  await deny(publish(sameSession,{...sampleA,people:[{name:'alex@example.invalid',scores:[10]}]}),'22023');
  await as(actor.b);
  const idB=await publish(sameSession,sampleB); assert.notEqual(idB,idA);
  const another = await publish(idA,sampleB); assert.notEqual(another,idA, 'a public board ID is not a write identifier');
  await deny(db.query('update sa_private.event_boards set payload=$1::jsonb where id=$2',[JSON.stringify(sampleB),idA]));
  await as(undefined);
  await deny(db.query('select director_id,session_ref,payload from sa_private.event_boards'));
  assert.equal(await read(freshSession),null);
  assert.equal((await read(idA)).title,'Review Event A');
  assert.equal((await read(idB)).people[0].scores[0],220);
  await as(actor.owner);
  const corrected=structuredClone(sampleA);
  corrected.people[1].scores[0]=184;
  Object.assign(corrected.events['Handicap Brackets'].brackets[0][0][0],{sb:184,hb:224,w:people[0].name});
  assert.equal(await publish(sameSession,corrected),idA);
  const idC=await publish(freshSession,{...sampleA,title:'New event'});
  assert.notEqual(idC,idA);
  await as(undefined);
  const amended=await read(idA);
  assert.equal(amended.events['Handicap Brackets'].brackets[0][0][0].w,'Fictional A');
  assert.equal(amended.people[1].scores[0],184);
  assert.deepEqual(Object.keys(amended).sort(),['events','people','title','tournament','updated']);
  assert.equal((await read(idB)).title,'Review Event B');
  assert.equal((await read(idC)).title,'New event');
});
