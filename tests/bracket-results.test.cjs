const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const assert = require('node:assert/strict');

const root = join(__dirname, '..');
const host = readFileSync(join(root, 'index.html'), 'utf8');
const cloud = readFileSync(join(root, 'cloud.js'), 'utf8');
const guest = readFileSync(join(root, 'results.js'), 'utf8');
const entities = {'&gt;':'>', '&lt;':'<', '&amp;':'&', '&quot;':'"', '&#39;':"'"};

function matchFromFrame(id, g, scratchB) {
  const people = [
    {id:'ja', name:'Fictional A', hc:15, scores:['210','0','210']},
    {id:'jb', name:'Fictional B', hc:40, scores:['0','0','0']},
  ];
  people[1].scores[g] = scratchB;
  const s = {people, brackets:[['ja','jb']], ties:{}, drawn:true};
  const src = host.split('id="' + id + '" srcdoc="')[1].split('</iframe>')[0]
    .replace(/&(?:gt|lt|amp|quot|#39);/g, entity => entities[entity]);
  const scoring = src.slice(src.indexOf('const person='), src.indexOf('function draw'));
  const serialize = src.match(/window\.publicResults=\(\)=>[^;]+;/)[0];
  const fixture = vm.runInNewContext(scoring + serialize + ';window.publicResults()', {s, window:{}});
  // Run the actual publishing projection without a network client.
  fixture.brackets[0][0][0].privateEmail = 'unused@example.invalid';
  const project = vm.runInNewContext(cloud + ';publicProjection', {supabase:{createClient(){return {}}}});
  return project({people:[], events:{fixture}}).events.fixture.brackets[0][0][0];
}

function guestCard(name, match) {
  // Run the production renderer with a minimal DOM fixture.
  const block = guest.slice(guest.indexOf('function bracketCard'), guest.indexOf('function resultsCard'));
  const node = (tag, text) => ({
    tag, text, children:[], dataset:{},
    append(...children) { this.children.push(...children); },
    setAttribute() {}
  });
  const format = value => value === '' || value == null || !Number.isFinite(Number(value));
  const render = vm.runInNewContext(block + ';bracketCard', {
    node, card: text => node('article', text), empty: text => node('p',text),
    list: value => Array.isArray(value) ? value : [], isPrint:false,
    validScore: value => !format(value), shown: value => format(value) ? '(blank)' : String(value)
  });
  const texts = (n, tag) => [ ...(n.tag === tag ? [n.text] : []), ...n.children.flatMap(c => texts(c, tag)) ];
  const card = render(name, [[[match]]], '');
  return {scores:texts(card,'strong'), outcome:texts(card,'small')};
}

for (const [id, g, name] of [['brackets',0,'Handicap Brackets'],['reversehand',2,'Handicap Reverse Brackets']]) {
  test(name + ' public scores agree with the advancing bowler before and after correction', () => {
    const first = matchFromFrame(id, g, '195');
    assert.equal(first.w, 'Fictional B');
    assert.equal(first.ha,225);
    assert.equal(first.hb,235);
    assert.equal(first.privateEmail,undefined);
    assert.deepEqual(guestCard(name,first),{scores:['225 handicap','235 handicap'],outcome:['Winner: Fictional B']});
    const correction = matchFromFrame(id,g,'184');
    assert.deepEqual(guestCard(name,correction),{scores:['225 handicap','224 handicap'],outcome:['Winner: Fictional A']});
    assert.deepEqual(guestCard(name,matchFromFrame(id,g,'')),{scores:['225 handicap','(blank)'],outcome:[]});
    assert.deepEqual(guestCard(name,matchFromFrame(id,g,'0')).scores,['225 handicap','40 handicap']);
  });
}
for (const [id, g, name] of [['scratch',0,'Scratch Brackets'],['reversescratch',2,'Scratch Reverse Brackets']]) {
  test(name + ' still shows scratch; legacy handicap boards label scratch-only values', () => {
    const match = matchFromFrame(id,g,'195');
    assert.equal(match.ha,undefined);
    assert.deepEqual(guestCard(name,match),{scores:['210','195'],outcome:['Winner: Fictional A']});
    assert.deepEqual(guestCard(name.replace('Scratch','Handicap'),match).scores,['210 scratch','195 scratch']);
  });
}
