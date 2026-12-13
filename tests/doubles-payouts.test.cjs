const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const root = join(__dirname, '..');
const host = readFileSync(join(root, 'index.html'), 'utf8');
let helper = '';
try { helper = readFileSync(join(root, 'doubles-payouts.js'), 'utf8'); } catch (e) { if(e.code !== 'ENOENT') throw e; }

function setup() {
  const data = {
    people: [...'ABCDEFGHI'].map((name,i)=>({name,b:1,h:0,q:0,d:i<8?1:0})),
    df: '5', dp: '36', first:60, host:10, doublesSplit: [60,30,10], ledger: {}, payouts: {}
  };
  const bracket = {drawn:true,host:3,prize:21,wins:[{name:'A',amount:15},{name:'H',amount:6}]};
  const d = {drawn:true,teams:['AB','CD','EF','GH'].map((names,i)=>({names:[...names],total:440-i*20}))};
  const finance = host.split('\n').find(line => line.startsWith('function finance('));
  assert.ok(finance);
  const env = {data, frames:{b:'b',s:'s',u:'u',v:'v',d:'d'}, $:k=>({contentWindow:{financial:()=>({b:bracket,d}[k])}}),
    roster:k=>k==='b'?[{name:'I',refund:3}]:[], norm:n=>n.trim().toLowerCase(), elimRefund:()=>0,
    elim:()=>({n:0}), splitRank:(teams,prizes)=>teams.map((t,i)=>({...t,amount:prizes[i]||0}))};
  const calc = vm.runInNewContext(helper+';'+finance+';finance',env);
  return {data,d,calc};
}
const asJson = value => JSON.parse(JSON.stringify(value));
const byName = f => Object.fromEntries(asJson(f.rows).map(([,row])=>[row.name,row]));

test('recipient-level ledger: $40 doubles, $24 bracket plus $3 refund', () => {
  const f=setup().calc();
  assert.deepEqual([f.totals.gross,f.totals.refund,f.prize,f.host,f.totals.win],[6700,300,5700,700,5700]);
  const b=byName(f);
  assert.deepEqual([... 'ABCDEFGH'].map(name=>b[name].byEvent.d),[1200,1200,600,600,0,0,0,0]);
  assert.deepEqual([b.A.win,b.H.win,b.I.refund,b.I.win],[2700,600,300,0]);
});

test('Game 2 corrections change award recipients, not the ledger totals', () => {
  const {d,calc}=setup();
  d.teams[2].total=450;
  const f=calc(),b=byName(f);
  assert.equal(f.totals.win,5700);
  assert.deepEqual([b.E.byEvent.d,b.F.byEvent.d,b.A.byEvent.d,b.B.byEvent.d,b.C.byEvent.d],[1200,1200,600,600,0]);
  assert.equal(b.A.win,2100);
});

test('custom split is independent of the pots and preserves cents', () => {
  const {data,calc}=setup();
  data.doublesSplit=[70,20,10];
  let f=calc(), b=byName(f);
  assert.deepEqual([b.A.byEvent.d,b.C.byEvent.d,f.doubles.host],[1400,400,400]);
  data.doublesSplit=[60,30,10];
  data.df='0.13';
  f=calc();
  b=byName(f);
  assert.deepEqual([b.A.byEvent.d,b.B.byEvent.d,b.C.byEvent.d,b.D.byEvent.d,f.doubles.host],[32,31,16,15,10]);
  assert.equal(f.doubles.gross,104);
  assert.equal(f.totals.gross-f.totals.refund,f.host+f.totals.win);
});

test('old manual prize and an invalid split cannot allocate Doubles money', () => {
  const {data,calc}=setup();
  for(const split of [undefined,[50,30,10],[25,65,10]]) {
    data.doublesSplit=split;
    const f=calc();
    assert.match(f.doubles.reason,/confirm.*percentages/i);
    assert.ok(f.unknown);
    assert.equal(f.totals.win,2100);
    assert.equal(byName(f).A.byEvent.d,0);
  }
});

test('unscored Game 2 and a tie crossing a paid rank hold Doubles payouts only', () => {
  const {d,calc}=setup();
  for (const v of [null,440,400]) {
    d.teams[1].total=v;
    const f=calc();
    assert.match(f.doubles.reason,v==null?/game 2/i:/tied/i);
    assert.equal(f.doubles.awards.length,0);
    assert.equal(byName(f).A.win,1500);
  }
  d.teams[1].total=420;
  d.teams[3].total=400;  // Third and fourth share a score; neither is paid.
  assert.equal(calc().doubles.reason,'');
});

test('one team cannot consume a second-place pool; explicit first-only is allowed', () => {
  const {data,d,calc}=setup();
  for(const p of data.people.slice(2))p.d=0;
  d.teams=d.teams.slice(0,1);
  assert.match(calc().doubles.reason,/not enough/i);
  data.doublesSplit=[90,0,10];
  const f=calc();
  assert.equal(f.doubles.reason,'');
  assert.deepEqual([byName(f).A.byEvent.d,byName(f).B.byEvent.d,f.doubles.host],[450,450,100]);
});

test('blank fee, missing draw or a duplicate team cannot produce payable awards', () => {
  const {data,d,calc}=setup();
  data.df='';
  assert.match(calc().doubles.reason,/fee/i);
  data.df='5';
  d.drawn=false;
  assert.match(calc().doubles.reason,/draw/i);
  d.drawn=true;
  d.teams[3]={...d.teams[0],names:['B','A']};
  const f=calc();
  assert.match(f.doubles.reason,/does not match/i);
  assert.equal(f.doubles.awards.length,0);
  assert.equal(f.totals.win,2100);
});
