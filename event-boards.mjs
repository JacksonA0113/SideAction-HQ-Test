export const SUPABASE_BOARD_SDK = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm';
const boardsById = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const isEventBoardId = value => typeof value === 'string' && boardsById.test(value);

const brackets = new Set(['Handicap Brackets', 'Scratch Brackets', 'Handicap Reverse Brackets', 'Scratch Reverse Brackets']);
const standings = new Set(['Handicap High Game & Series', 'Scratch High Game & Series', 'Scratch Eliminator', 'Handicap Eliminator']);
const doubles = 'Blind Draw Doubles';
const events = new Set([...brackets,...standings,doubles]);
const statusOptions = ['Pending', 'Final', 'Advances', 'Eliminated'];
const list = (value,maximum,map) => {
  if (!Array.isArray(value)) return [];
  if (value.length > maximum) throw Error('Too many results to publish on one event board.');
  return value.map(map);
};
const count = (value, max=99999) => {
  if (!['string','number'].includes(typeof value) || (typeof value === 'string' && !/^\d+$/.test(value))) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 && n <= max ? n : null;
};
const label = (value, max=100) => {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s || Array.from(s).length > max || /[@\u0000-\u001f\u007f]/u.test(s) || isEventBoardId(s)) {
    throw Error('Use public display names, not email addresses, codes or account details.');
  }
  return s;
};
const scoreCard = scores => list(scores,30,value=>count(value,300));
const match = row => ({
  a:label(row?.a), b:label(row?.b), w:label(row?.w), split:row?.split === true,
  sa:count(row?.sa,300), sb:count(row?.sb,300), ha:count(row?.ha), hb:count(row?.hb)
});

export function projectEventBoard(title, source, roster = []) {
  const name = label(title,80);
  if (!name) throw Error('Enter a name for this event board.');
  if (!source || !Array.isArray(source.people)) throw Error('Wait for the event pages to load.');
  const mode = source.tournament || null;
  const eventList = Object.entries(source.events || {}).filter(([kind]) => events.has(kind));
  return {
    title:name,
    people:list(source.people.length ? source.people : roster,500,row=>({
      name:label(row?.name), scores:scoreCard(row?.scores),
      entries:list(row?.entries,9,n=>events.has(n) ? n : null).filter(Boolean)
    })),
    events:Object.fromEntries(eventList.map(([kind,event]) => {
      if (brackets.has(kind)) return [kind,{brackets:list(event?.brackets,500,set=>list(set,3,round=>list(round,4,match)))}];
      if (kind === doubles) return [kind,{teams:list(event?.teams,1000,team=>({
        names:list(team?.names,2,n=>label(n)), total:count(team?.total)
      }))}];
      return [kind,list(event,4,round=>list(round,500,row=>({
        name:label(row?.name), score:count(row?.score),
        status:statusOptions.includes(row?.status) ? row.status : null
      })))];
    })),
    ...(mode ? {tournament:{
      name:label(mode.name,100) || 'Tournament',
      format:mode.format === 'match' ? 'match' : 'sweeper',
      scoring:mode.scoring === 'handicap' ? 'handicap' : 'scratch',
      qualifyingGames:count(mode.qualifyingGames,30),
      standings:list(mode.standings,500,row=>({
        place:count(row?.place,500), name:label(row?.name), scores:scoreCard(row?.scores),
        total:count(row?.total), scratch:count(row?.scratch)
      })),
      matchRounds:list(mode.matchRounds,12,round=>list(round,250,row=>({
        a:label(row?.a), b:label(row?.b), winner:label(row?.winner), bye:row?.bye === true,
        scoreA:count(row?.scoreA), scoreB:count(row?.scoreB)
      })))
    }} : {})
  };
}

export function eventBoardLink(id, location) {
  if (!isEventBoardId(id)) throw Error('The board has not been published.');
  const url = new URL('results.html',location);
  url.searchParams.set('board',id);
  return url.href;
}

export function createEventBoardControls({client, director, getSession, getSource, part}) {
  const root = part('section');
  root.id = 'event-board-publish';
  root.hidden = true;
  const status = part('p');
  status.setAttribute('role','status');
  status.id = 'event-board-publish-status';
  const form = part('form'), label = part('label','Public event title ');
  const title = part('input');
  title.required = true;
  title.maxLength = 80;
  const submit = part('button','Publish this event');
  const result = part('div');
  result.hidden = true;
  const open = part('a','Open guest results');
  const link = part('input');
  link.readOnly = true;
  link.setAttribute('aria-label','Public event results link');
  link.onfocus = () => link.select();
  const copy = part('button','Copy guest link');
  copy.type = 'button';
  copy.onclick = async () => {
    if (result.hidden) return;
    try { await navigator.clipboard.writeText(link.value); status.textContent = 'Guest link copied.'; }
    catch { link.focus(); link.select(); status.textContent = 'Copy the selected guest link.'; }
  };
  label.append(title);
  form.append(label,submit);
  const qrBlock = part('p');
  qrBlock.hidden = true;
  const qrImage = part('img');
  qrImage.alt = 'Scan this QR code for this event’s public results';
  qrImage.width = 192;
  qrImage.height = 192;
  qrImage.style.display = 'block';
  qrImage.style.imageRendering = 'pixelated';
  qrImage.style.marginBlockEnd = '.5rem';
  const downloadQR = part('a','Download printable event QR');
  downloadQR.download = 'sideaction-event-results-qr.gif';
  qrBlock.append(qrImage,downloadQR);
  result.append(open,' ',link,copy,qrBlock);
  root.append(part('h3','Publish this event for guests'),
    part('p','Other devices can open this event’s link without an account. It shares bowler names and scores, not private account details or payout records.'),
    form,status,result);

  let actor = null, serial = 0, busy = false, visibleSession = null;
  const reset = () => {
    result.hidden = true;
    open.removeAttribute('href');
    link.value = '';
    qrBlock.hidden = true;
    qrImage.removeAttribute('src');
    downloadQR.removeAttribute('href');
    status.textContent = '';
  };
  function setActor(id) {
    const s = getSession(false);
    root.hidden = !id;
    if (id !== actor || s !== visibleSession) {
      ++serial;
      reset();
      title.value = '';
      actor = id;
      visibleSession = s;
    }
    submit.disabled = !id || busy;
  }
  form.onsubmit = async event => {
    event.preventDefault();
    if (!actor || busy || !form.reportValidity()) return;
    let capture;
    try { capture = getSource(); }
    catch { status.textContent = 'Wait for the event pages to load.'; return; }
    if (!capture) { status.textContent = 'Wait for the event pages to load.'; return; }
    let payload;
    try { payload = projectEventBoard(title.value,capture.source,capture.roster); }
    catch (error) { status.textContent = error.message; return; }
    if (!payload.people.some(person=>person.name) && !payload.tournament?.standings.some(person=>person.name)) {
      status.textContent = 'Register at least one bowler before publishing.';
      return;
    }
    if (!confirm('Publish names and scores for “' + payload.title + '”? Anyone with this event link can see them.')) return;
    let session;
    try { session = getSession(true); }
    catch { status.textContent = 'Could not save the event identity. No results were published.'; return; }
    if (!isEventBoardId(session)) { status.textContent = 'Could not create a stable event identity.'; return; }
    visibleSession = session;
    const ticket = serial, owner = actor;
    const stillCurrent = () => ticket === serial && !root.hidden && session === getSession(false);
    busy = true;
    submit.disabled = true;
    status.textContent = 'Publishing this event…';
    try {
      if (await director() !== owner || !stillCurrent()) return;
      const snapshot = getSource();
      if (!snapshot || JSON.stringify(projectEventBoard(title.value,snapshot.source,snapshot.roster)) !== JSON.stringify(payload)) {
        status.textContent = 'Results changed while access was checked. Review the new scores and publish again.';
        return;
      }
      const {data,error} = await client.rpc('sa_publish_event_board',{p_session_ref:session,p_payload:payload});
      if (!stillCurrent()) return;
      if (error?.code === '42501') throw Error('Only a confirmed director can publish results.');
      if (error || !isEventBoardId(data)) throw Error('The event was not confirmed published. Try again.');
      link.value = eventBoardLink(data,window.location.href);
      open.href = link.value;
      open.target = '_blank';
      open.rel = 'noopener';
      result.hidden = false;
      status.textContent = 'Published this event. Publish updates here to keep the same guest link.';
      try {
        const {eventBoardQR} = await import('./event-board-qr.mjs');
        if (stillCurrent()) {
          const qr = eventBoardQR(link.value);
          qrImage.src = qr;
          downloadQR.href = qr;
          qrBlock.hidden = false;
        }
      } catch { /* The public link still works if the optional QR cannot be shown. */ }
    } catch (error) {
      if (stillCurrent()) status.textContent = error.message;
    } finally {
      busy = false;
      submit.disabled = !actor;
    }
  };
  return {root,setActor};
}
