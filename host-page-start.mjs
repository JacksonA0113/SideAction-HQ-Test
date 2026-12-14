import {config, stagingAccountsReady} from './accounts-config.mjs';
import {formatPrize, resultCode} from './bowler-history.mjs';
import {createEventBoardControls, isEventBoardId, SUPABASE_BOARD_SDK} from './event-boards.mjs';

const directorKinds = new Set(['owner','complimentary','trialing','active']);
const sdk = SUPABASE_BOARD_SDK;
const stageAuth = {flowType:'pkce',storageKey:'sideaction-hq-staging-auth-v1'};

function part(tag,text) {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  return e;
}
function notice(text) {
  const item = part('p',text);
  item.setAttribute('role','status');
  document.body.prepend(item);
}
function classic(src) {
  return new Promise((resolve,reject)=>{
    const script = document.createElement('script');
    script.src = src;
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
}

async function isolatedClaims() {
  let createClient;
  try { ({createClient} = await import(sdk)); }
  catch { hostAccess('blocked','Could not check director access to staging. Try again before entering scores.'); return; }
  const client = createClient(config.supabaseUrl, config.supabasePublishableKey, {auth:stageAuth});
  notice('Isolated staging: use fictional data only. The live host cloud is disabled on this page.');
  const printPrivacy = part('style', '@media print { #private-handoff12 { display:none !important } }');
  document.head.append(printPrivacy);
  let epoch = 0;
  async function director() {
    const {data:{user}={},error} = await client.auth.getUser();
    if (error || !user || !FinalizedClaims.isId(user.id)) return null;
    const info = await client.rpc('sa_account_info');
    if (info.error || info.data?.user_id !== user.id || !directorKinds.has(info.data.membership_kind)) return null;
    return user.id;
  }
  const eventBoard = config.enableEventBoards === true ? createEventBoardControls({
    client, director, part,
    getSource() {
      const source = publicData();
      return source && {source, roster:data.people.map(p=>({name:p.name, scores:sessionScores(p)}))};
    },
    getSession(create) {
      if (!isEventBoardId(data.publicBoardSessionRef) && create) {
        data.publicBoardSessionRef = crypto.randomUUID();
        save();
        if (read('sideaction-v9', {})?.publicBoardSessionRef !== data.publicBoardSessionRef)
          throw Error('Event identity did not persist.');
      }
      return data.publicBoardSessionRef || null;
    }
  }) : null;
  // Session tools are recreated on every open. Move the same director controls
  // into the new panel, and clear any prior link after leaving or resetting.
  const attachEventBoard = () => {
    if (eventBoard) document.getElementById('event-board-mount')?.append(eventBoard.root);
  };
  document.addEventListener('sideaction:session-tools-opened', attachEventBoard);
  document.addEventListener('sideaction:session-reset', () => {
    if (eventBoard) eventBoard.setActor(null);
    void refreshHostGate();
  });
  attachEventBoard();
  let gateRevision = 0;
  async function refreshHostGate({hide = false} = {}) {
    const ticket = ++gateRevision;
    if (hide) {
      hostAccess("pending","Checking director access…");
      if (!document.getElementById('event-board-mount')) eventBoard?.root.remove();
    }
    let id;
    try { id = await director(); } catch {}
    if (ticket !== gateRevision) return false;
    eventBoard?.setActor(id);
    if (id) hostAccess("allowed");
    else hostAccess("blocked","Only confirmed directors can register bowlers or enter scores. Bowler accounts can view and claim results.");
    return Boolean(id);
  }
  async function render() {
    const ticket = ++epoch, root = document.getElementById('private-handoff12');
    if (!root) return;
    root.hidden = false;
    const status = part('p','Checking staging director access…');
    status.setAttribute('role','status');
    const accountLink = part('a','Open staging sign-in');
    accountLink.href = 'accounts.html';
    const logins = part('p');
    logins.append(accountLink);
    root.replaceChildren(part('h3','Private result handoff'), logins, status);
    let actor;
    try { actor = await director(); } catch {}
    if (ticket !== epoch || !root.isConnected) return;
    if (!actor) { status.textContent = 'Sign in with a confirmed staging director account to prepare result codes.'; return; }

    let snapshot;
    try { snapshot = verifiedClaim12(); }
    catch (error) { status.textContent = error.message; return; }
    const form = part('form'), pick = part('select');
    const label = part('label', 'Registered bowler ');
    const blank = part('option','Choose a verified entry');
    blank.value = '';
    pick.required = true;
    pick.append(blank);
    for (const entry of snapshot.evidence.entries) {
      const option = part('option', entry.label);
      option.value = entry.id;
      pick.append(option);
    }
    label.append(pick);
    const submit = part('button','Prepare private result');
    submit.type = 'submit';
    const details = part('p');
    const output = part('output');
    const receipt = part('section');
    receipt.hidden = true;
    const copy = part('button','Copy private code');
    copy.type = 'button';
    copy.onclick = async () => {
      if (!output.textContent || ticket !== epoch) return;
      try { await navigator.clipboard.writeText(output.textContent); status.textContent = 'Private code copied.'; }
      catch { status.textContent = 'Select the code to copy it manually.'; }
    };
    receipt.append(part('p','Give this one-time code only to the intended bowler. Do not post it on the results board.'), output, copy);
    form.append(label, details, submit);
    root.append(form, receipt);
    status.textContent = 'Only the checked, finalized results below are included. No account is needed to bowl or view public results.';
    pick.onchange = () => {
      output.textContent = '';
      receipt.hidden = true;
      const row = snapshot.evidence.entries.find(entry=>entry.id===pick.value);
      details.textContent = row ? 'Scratch: ' + row.scores.join(' / ') + ' · Settled side-action prizes: ' + formatPrize(row.prize) : '';
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled || ticket !== epoch) return;
      receipt.hidden = true;
      output.textContent = '';
      const id = pick.value;
      submit.disabled = true;
      pick.disabled = true;
      try {
        const current = verifiedClaim12();
        if (current.revision !== snapshot.revision || current.evidence.sessionId !== snapshot.evidence.sessionId ||
            JSON.stringify(current.evidence) !== JSON.stringify(snapshot.evidence))
          throw Error('Reopen Statistics and review the updated finalized entry.');
        const row = current.evidence.entries.find(e=>e.id===id);
        const payload = FinalizedClaims.payload(current,id);
        if (!confirm('Prepare a private result for ' + row.label +
            '? If this result is already linked, the same private history entry will be updated.')) return;
        if (await director() !== actor || ticket !== epoch || !root.isConnected) return;
        // Recheck after the account round-trip as another action may have changed the session.
        if (JSON.stringify(verifiedClaim12()) !== JSON.stringify(current))
          throw Error('The finalized result changed. Review it again before issuing a code.');
        const {data:response,error} = await client.rpc('sa_prepare_finalized_bowler_result',payload);
        if (ticket !== epoch || !root.isConnected || (await director()) !== actor || ticket !== epoch) return;
        if (JSON.stringify(verifiedClaim12()) !== JSON.stringify(current))
          throw Error('The session changed while this was saving. Finalize the correction and prepare it again before sharing a code.');
        if (error?.code === '42501') throw Error('This director is no longer authorized for the finalized session.');
        if (error?.code === '22023' || error?.code === '40001')
          throw Error('Staging rejected an out-of-date or inconsistent result. Check the finalized session before trying again.');
        if (error) throw Error('The staging result was not confirmed. No code was displayed.');
        if (response?.status === 'updated') {
          status.textContent = 'The same linked result was updated. No new code is needed.';
        } else if (response?.status === 'ready' && typeof response.code === 'string' && resultCode(response.code)) {
          output.textContent = response.code;
          receipt.hidden = false;
          status.textContent = 'Private result prepared. Only share this code with the selected bowler.';
        } else throw Error('Staging did not confirm this preparation.');
      } catch (error) { if (ticket === epoch && root.isConnected) status.textContent = error.message; }
      finally { if (ticket === epoch && root.isConnected) { submit.disabled = false; pick.disabled = false; } }
    };
  }
  document.addEventListener('sideaction:statistics-opened',render);
  document.addEventListener('sideaction:statistics-closed',()=>{
    ++epoch;
    document.getElementById('private-handoff12')?.replaceChildren();
  });
  client.auth.onAuthStateChange(event=>{
    if (['SIGNED_OUT','SIGNED_IN','USER_UPDATED'].includes(event)) {
      ++epoch;
      document.getElementById('private-handoff12')?.replaceChildren();
      if (event === 'SIGNED_OUT') {
        eventBoard?.setActor(null);
        hostAccess("blocked","Sign in as a director to enter scores.");
      }
      setTimeout(async () => {
        if (await refreshHostGate() && !document.getElementById('stats12')?.hidden) await render();
      },0);
    }
  });
  document.addEventListener('visibilitychange',() => {
    if (!document.hidden) void refreshHostGate({hide: true});
  });
  if (await refreshHostGate() && !document.getElementById('stats12')?.hidden) await render();
}

function hostAccess(state, message) {
  document.documentElement.dataset.hostAccess = state;
  const field = document.getElementById('director-access-state');
  if (message && field) field.textContent = message;
}
if (config.enabled) {
  if (stagingAccountsReady()) isolatedClaims().catch(()=>hostAccess('blocked','Could not check staging director access.'));
  else hostAccess('blocked','Invalid staging configuration. Director access is locked.');
} else {
  // Keep the existing legacy/offline behavior on unconfigured review checkouts.
  // A separately configured staging page never uses the legacy host cloud.
  hostAccess("allowed");
  try {
    await classic('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2');
    await classic('cloud.js');
    await classic('host.js');
  } catch { notice('Host cloud is unavailable. Local side action still works.'); }
}
