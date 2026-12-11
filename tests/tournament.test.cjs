const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../tournament.js');

const row = (name, scores, hc = 0) => ({name, scores, hc});
const mock = [
  row('April', ['210','209','211','207','223'], 2),
  row('Ben', ['201','199','199','199','202'], 6),
  row('Clara', ['190','191','180','194','191'], 10),
  row('Darien', ['176','180','170','174','184'], 12),
  row('Elsie', ['168','165','170','171','167'], 20),
];
const settings = custom => T.settings({
  mode:'tournament', name:'Mock Five-Game Sweeper', qualifyingGames:5, prizes:[10000,6000,2501,1500], ...custom
}, 5);

test('configuration defaults to side action and validates proposed prizes in cents', () => {
  assert.equal(T.settings(undefined, 5).mode, 'side-action');
  assert.equal(T.settings(undefined, 5).qualifyingGames, 5);
  assert.deepEqual(T.parsePrizes(' $100, 60.50, 0, 0.01 '), [10000,6050,0,1]);
  for (const invalid of ['-4','1.333','5,','NaN','1e3']) assert.throws(() => T.parsePrizes(invalid));
  assert.equal(T.publicResults({people:mock, gameCount:5}), null);
});

test('five complete games decide scratch and handicap, and bad or missing scores never rank', () => {
  let scratch = T.bowlers(mock, settings({}));
  let handicap = T.bowlers([...mock, row('Missing', [100,null,100,100,100]), row('Invalid', [100,' ',100,100,100])], settings({scoring:'handicap'}));
  assert.deepEqual(scratch.map(p => p.total), [1060,1000,946,884,841]);
  assert.equal(handicap[0].total, 1070);
  assert.equal(handicap.find(p => p.name === 'Elsie').total, 941);
  assert.equal(handicap.find(p => p.name === 'Missing').place, null);
  assert.equal(handicap.find(p => p.name === 'Invalid').place, null);
  assert.deepEqual(T.bowlers([row('Zero is a score', [0,'0',0,0,0])], settings({})).map(p=>p.total),[0]);
  assert.equal(mock[0].scores.length, 5);
});

test('sweeper sees all five scores and withholds the payout plan until scores are complete', () => {
  const config = settings({prizes:[10000,5001]});
  const scores = [201,201,190,200,208];
  let m = [row('Asha', scores), row('Beck', scores), row('Chi', [190,190,190,190,190])];
  let out = T.publicResults({state:config,people:m,gameCount:5});
  assert.deepEqual(out.standings.map(r=>r.place), [1,1,3]);
  assert.deepEqual(out.payouts,[{place:1,name:'Asha',amount:7501},{place:1,name:'Beck',amount:7500}]);
  assert.equal(out.standings[0].scores.length, 5);
  assert.ok(!('handicap' in out.standings[0]) && !('id' in out.standings[0]));
  m.push(row('Dee', [110,'',120,120,120]));
  out = T.publicResults({state:config,people:m,gameCount:5});
  assert.deepEqual(out.payouts, []);
});

test('tied qualification across the cut requires unique roll-off ordering', () => {
  const config = settings({format:'match',cut:2});
  const rows = T.bowlers([row('First',[200,201,202,223,241]), row('Second',[200,200,200,200,200]), row('Third',[200,200,200,200,200])],config);
  assert.throws(() => T.makeDraw(config, rows), /roll-off/);
  assert.throws(() => T.makeDraw(config, rows, {2:['second','second']}), /roll-off/);
  assert.deepEqual(T.makeDraw(config, rows, {2:['third','second']}).seeds.map(x => x.name), ['First','Third']);
});

test('high/low byes, recorded roll-off, tied third place, and correction invalidation', () => {
  let c = settings({format:'match',cut:8});
  c.draw = T.makeDraw(c, T.bowlers(mock,c));
  assert.deepEqual(T.seedPositions(5),[1,8,4,5,2,7,3,6]);
  let first = T.matchRounds(c)[0];
  assert.deepEqual(first.filter(m => m.bye).map(m => m.winner.seed), [1,2,3]);
  assert.deepEqual([first[1].a.name,first[1].b.name], ['Darien','Elsie']);
  c = T.updateMatch(c, first[1], T.matchRecord(c,first[1],190,180,''));
  let semis = T.matchRounds(c)[1];
  assert.deepEqual(semis.map(m=>[m.a.name,m.b.name]), [['April','Darien'], ['Ben','Clara']]);
  c = T.updateMatch(c,semis[0],T.matchRecord(c,semis[0],209,189,''));
  c = T.updateMatch(c,semis[1],T.matchRecord(c,semis[1],198,201,''));
  let final = T.matchRounds(c)[2][0];
  assert.throws(() => T.matchRecord(c,final,220,220,''), /roll-off/);
  c = T.updateMatch(c,final,T.matchRecord(c,final,220,220,'clara'));
  let out = T.publicResults({state:c,people:mock,gameCount:5});
  assert.equal(out.matchRounds[2][0].winner,'Clara');
  assert.deepEqual(out.payouts,[
    {place:1,name:'Clara',amount:10000},{place:2,name:'April',amount:6000},
    {place:3,name:'Ben',amount:2001},{place:3,name:'Darien',amount:2000},
  ]);
  assert.equal(out.payouts.reduce((a,b)=>a+b.amount,0),20001);
  const changed = mock.map(p => p.name === 'Ben' ? {...p,scores:[...p.scores.slice(0,4),203]} : p);
  out = T.publicResults({state:c,people:changed,gameCount:5});
  assert.deepEqual(out.matchRounds, []);
  assert.deepEqual(out.payouts, []);
  c = T.updateMatch(c,first[1],T.matchRecord(c,first[1],160,188,''));
  assert.ok(c.matches['1:1']);
  assert.ok(!c.matches['1:0']);
  assert.ok(!c.matches['2:0']);
});

test('match handicap is applied to scratch before resolving a tie', () => {
  const c = settings({format:'match',cut:2,scoring:'handicap'});
  c.draw = T.makeDraw(c,T.bowlers(mock,c));
  const m = T.matchRounds(c)[0][0];
  assert.equal(m.a.name, 'April');
  assert.equal(m.b.name, 'Ben');
  assert.throws(()=>T.matchRecord(c,m,200,196,''), /roll-off/);
  const rec = T.matchRecord(c,m,200,196,'ben');
  const final = T.matchRounds(T.updateMatch(c,m,rec)).at(-1)[0];
  assert.equal(final.winner.name, 'Ben');
  assert.equal(final.result.scoreA, 202);
  assert.equal(final.result.scoreB, 202);
});
