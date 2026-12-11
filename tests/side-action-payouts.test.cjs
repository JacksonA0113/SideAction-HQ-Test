const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const assert = require('node:assert/strict');

const source = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
const defs = ['scoreAt','sessionScores','potScore','elimRefund','splitRank','graduated','elim']
  .map(name => source.split('\n').find(line => line.startsWith('function ' + name + '(')));
assert.ok(defs.every(Boolean));
function fixture(n, locked=true) {
  const data = {locked, people:Array.from({length:n}, (_, i) => ({
    name:'Mock ' + (i + 1), x:1, y:1, hc:24, scores:['230','220','210','200','190'].map(v=>String(Number(v)-i))
  }))};
  return vm.runInNewContext('const SIDE_ACTION_GAMES=3;\n'+defs.join('\n')+';({data,elim,elimRefund,potScore,splitRank})',{data});
}
const clean = x => JSON.parse(JSON.stringify(x));

test('24 entries at strict 1:6: four paid places, 24 → 12 → 6, $216 distributed in cents', () => {
  const f=fixture(24);
  for(const key of ['x','y']) {
    const result=f.elim(key);
    assert.equal(result.done,true);
    assert.equal(result.prizes.length,4);
    assert.deepEqual(clean(result.rounds.map(r=>r.rows.length)),[24,12,6]);
    assert.equal(result.prizes.reduce((a,b)=>a+b,0),21600);
    assert.equal(result.wins.reduce((n,r)=>n+r.amount,0),21600);
    assert.equal(result.wins.filter(r=>r.amount>0).length,4);
  }
});
test('below minimum, scratch and handicap fees refund only after locking', () => {
  const f=fixture(5,false);
  assert.equal(f.elimRefund(f.data.people[0]),0);
  f.data.locked=true;
  assert.equal(f.elimRefund(f.data.people[0]),2000);
  assert.equal(f.elim('x').prizes.length,0);
});
test('side-event series counts just the first three; incomplete is not a zero', () => {
  const f=fixture(1), p=f.data.people[0];
  p.scores=['180','190','200','210','220'];
  assert.equal(f.potScore(p,'q',3),570);
  assert.equal(f.potScore(p,'h',3),642);
  p.scores=['180','190'];
  assert.equal(f.potScore(p,'h',3),null);
  p.scores=['0','190','200'];
  assert.equal(f.potScore(p,'h',3),462);
});
test('tied first divides the combined first and second amount without dropping a cent', () => {
  const f=fixture(3), rows=[{name:'A',v:220},{name:'B',v:220},{name:'C',v:210}];
  const res=f.splitRank(rows,[101,50,25]);
  assert.deepEqual(clean(res.map(r=>r.amount)),[76,75,25]);
});
