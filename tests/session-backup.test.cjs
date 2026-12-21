const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');
const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
const history = 'sideaction-v10-history', presets = 'sideaction-v11-presets';
const roster = 'sideaction-v9', ledger = 'sideaction-v1';
const people = name => JSON.stringify({people:[{name,scores:[192,184,211]}]});
const toolsBody = html.slice(html.indexOf("$('backup10').onclick"),html.indexOf("$('bow10').onchange"));
const helpers = html.slice(html.indexOf('function snapshot()'),html.indexOf('function download10'));
function fixture(entries = {}, failAt = 0) {
  const db = new Map(Object.entries(entries)), ui = new Map(), messages = [];
  let writes=0, reloads=0, file, installed;
  const element = id => {
    if(!ui.has(id)) ui.set(id,{});
    return ui.get(id);
  };
  const context = {
    $:element,VKEY:history,keys:[roster,ledger,history,presets],alert:msg=>messages.push(msg),
    publicData:()=>({standings:[225]}),finance:()=>({paid:1500}),
    download10:(name,text)=>{file=JSON.parse(text)},confirm:()=>true,
    location:{reload:()=>reloads++},
    localStorage:{
      getItem:key=>db.get(key)??null,
      setItem:(key,value)=>{if(++writes===failAt)throw Error('Quota');db.set(key,value)},
      removeItem:key=>{if(++writes===failAt)throw Error('Quota');db.delete(key)},
    },
    tools10:()=>installed(),
  };
  let archiveButton;
  element('tools10').querySelectorAll=()=>db.has(history)?[archiveButton={dataset:{h:'0'}}]:[];
  installed=()=>vm.runInNewContext('const h=JSON.parse(localStorage.getItem(VKEY)||"[]");'+helpers+toolsBody,{...context});
  installed();
  return {db,messages,reloads:()=>reloads,save:()=>element('archive10').onclick(),
    full:()=>{element('backup10').onclick();return file},single:()=>{archiveButton.onclick();return file},
    restore:async data=>{element('restore10').files=[{text:async()=>JSON.stringify(data)}];await element('restore10').onchange()}};
}
test('12 saves stay flat; full backup restores names, scores, ledger, presets and history on a clean origin',async()=>{
  const source = fixture({[roster]:people('A'),[ledger]:'{"paid":1500}',[presets]:'{"preset":true}'});
  for(let i=0;i<12;i++){
    source.db.set(roster,people('Bowler '+i));
    source.save();
  }
  const backup=source.full(), archives=JSON.parse(backup.storage[history]);
  assert.equal(archives.length,12);
  assert(backup.storage[history].length<5000);
  assert(archives.every(x=>!(history in x.storage)&&!(presets in x.storage)));
  const target=fixture();
  await target.restore(backup);
  assert.deepEqual(Object.fromEntries(target.db),backup.storage);
  assert.equal(target.reloads(),1);
});
test('older nested copies are flattened, and restoring one older archive does not overwrite history or presets',async()=>{
  const archived = {date:'previous',storage:{[roster]:people('First'),[history]:'[]',[presets]:'{}'},results:{},finance:{paid:1500}};
  const source=fixture({[roster]:people('Newer'),[history]:JSON.stringify([archived]),[presets]:'{"keep":1}'});
  const backup=source.full();
  assert(!Object.hasOwn(JSON.parse(backup.storage[history])[0].storage,history));
  assert(source.db.get(history).includes('"[]"')); // exporting never edits the stored archive
  await source.restore({version:10,...archived});
  assert.equal(source.db.get(roster),people('First'));
  assert.equal(source.db.get(history),JSON.stringify([archived]));
  assert.equal(source.db.get(presets),'{"keep":1}');
  assert.equal(source.single().kind,'session-archive');
});
test('a rejected second write restores originals; reopening from storage sees no hybrid or reload',async()=>{
  const original={[roster]:people('Old'),[ledger]:'{"paid":900}',[history]:'[]'};
  const target=fixture(original,2);
  await target.restore({version:10,storage:{[roster]:people('New'),[ledger]:'{"paid":800}',[history]:'[]'}});
  assert.match(target.messages[0],/previous data was kept/);
  assert.equal(target.reloads(),0);
  const reopened=fixture(Object.fromEntries(target.db));
  assert.deepEqual(Object.fromEntries(reopened.db),original);
});
