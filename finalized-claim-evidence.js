/* Derive staging claim payloads strictly from the host's own finalized roster and settlement. */
(function (global) {
  'use strict';
  const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  const isId = value => typeof value === 'string' && UUID.test(value);
  const maxCents = 999999999;
  const cents = value => Number.isSafeInteger(value) && value >= 0 && value <= maxCents;
  const version = value => Number.isInteger(value) && value >= 1 && value <= 2147483647;
  const pins = value => typeof value === 'string' && /^\d{1,3}$/.test(value) && Number(value) <= 300;
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const fail = message => { throw Error(message); };
  const newId = () => global.crypto?.randomUUID?.() ?? null;

  function candidate({sessionId,date,gameCount,people,finance,issues,tournament}) {
    if (!isId(sessionId)) fail('Finalize the active session before preparing a private result.');
    if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(date) || !Number.isFinite(Date.parse(date)))
      fail('The session date could not be verified.');
    if (!Array.isArray(issues) || issues.length) fail('Resolve all session finalization and settlement checks first.');
    if (!Number.isInteger(gameCount) || gameCount < 1 || gameCount > 30 || !Array.isArray(people) || !people.length)
      fail('A complete session roster and game count are required.');
    if (tournament?.mode === 'tournament') {
      if (!Array.isArray(tournament.standings) || tournament.standings.length !== people.length ||
          tournament.standings.some(p => p.total == null) ||
          (tournament.format === 'match' && !tournament.matchRounds?.at(-1)?.[0]?.winner))
        fail('Finish tournament scoring and any match play before preparing a private result.');
      if (tournament.hasPrizePlan)
        fail('Tournament prize plans are not part of the settled side-action ledger. Do not issue this result while tournament prizes are configured.');
    }
    const roster = new Map(), names = new Set();
    for (const person of people) {
      const {claimEntryId:entryId,name,scores} = person;
      const label = typeof name === 'string' ? name.trim() : '';
      if (!isId(entryId) || roster.has(entryId) || !label || names.has(label.toLowerCase()))
        fail('The roster has missing or ambiguous private entry references. Do not match results by name.');
      if (!Array.isArray(scores) || scores.length !== gameCount || !scores.every(pins))
        fail('Enter every session game for every bowler before preparing private results.');
      names.add(label.toLowerCase());
      roster.set(entryId,{id:entryId,label,scores:scores.map(Number)});
    }
    const {rows,totals,prize,host,unknown} = finance ?? {};
    if (unknown !== false || !Array.isArray(rows) || rows.length !== roster.size ||
        ![prize,host,totals?.gross,totals?.refund,totals?.paid,totals?.returned,totals?.win,totals?.paidout,totals?.owed].every(cents) ||
        totals.owed !== 0 || totals.win !== totals.paidout || totals.win !== prize ||
        totals.gross - totals.refund !== prize + host ||
        totals.paid - totals.returned !== totals.gross - totals.refund)
      fail('Payouts, charges, and refunds must reconcile before preparing private results.');
    const settled = new Set();
    let assigned = 0;
    for (const [, r] of rows) {
      const entry = roster.get(r?.claimEntryId);
      if (!entry || settled.has(entry.id))
        fail('The payout ledger does not have a unique reference for each private entry.');
      if (![r.charge,r.refund,r.win,r.paidout,r.paid,r.returned].every(cents) ||
          r.win !== r.paidout || r.balance !== 0 || r.charge-r.refund !== r.paid-r.returned ||
          !r.byEvent || Object.values(r.byEvent).some(v=>!cents(v)) ||
          Object.values(r.byEvent).reduce((sum,v)=>sum+v,0) !== r.win)
        fail('One or more bowler balances or payouts are unsettled.');
      entry.prize = r.win;
      entry.awards = Object.entries(r.byEvent).sort(([a],[b])=>a.localeCompare(b));
      assigned += r.win;
      settled.add(entry.id);
    }
    if (assigned !== prize) fail('The payout ledger does not match the final prize total.');
    const eventName = tournament?.mode === 'tournament' && tournament.name?.trim()
      ? tournament.name.trim().slice(0,120) : 'SideAction HQ Session';
    return {sessionId,eventName,eventDate:date.slice(0,10),entries:[...roster.values()].sort((a,b)=>a.id.localeCompare(b.id))};
  }

  function capture(context, previous) {
    const evidence = candidate(context);
    if (previous?.evidence?.sessionId === evidence.sessionId && version(previous.revision)) {
      if (same(previous.evidence,evidence)) return previous;
      if (previous.revision === 2147483647) fail('This finalized session has reached its revision limit.');
      return {revision:previous.revision+1,evidence};
    }
    return {revision:1,evidence};
  }

  function verified(archives, context) {
    const matches = Array.isArray(archives) && archives.filter(s=>s?.id===context.sessionId);
    if (matches?.length === 1 && matches[0].privateClaimBlock) fail(matches[0].privateClaimBlock);
    if (!matches || matches.length !== 1 || !version(matches[0].privateClaim?.revision) ||
        matches[0].privateClaim.evidence?.sessionId !== context.sessionId)
      fail('Finalize or update the active session before preparing a private result.');
    const stored = matches[0].privateClaim;
    if (!same(stored.evidence,candidate(context)))
      fail('The active session changed after finalization. Finalize or update it again before preparing a private result.');
    return stored;
  }

  function payload(snapshot, entryId) {
    const entries = snapshot?.evidence?.entries?.filter(e=>e.id===entryId);
    if (!isId(entryId) || entries?.length !== 1 || !version(snapshot.revision))
      fail('Select a single verified registration.');
    const {scores,prize} = entries[0];
    return {
      p_session_id:snapshot.evidence.sessionId,
      p_entry_id:entryId,
      p_revision:snapshot.revision,
      p_event_name:snapshot.evidence.eventName,
      p_event_date:snapshot.evidence.eventDate,
      p_scratch_scores:scores,
      p_prize_cents:prize,
    };
  }

  const api = {isId,newId,capture,verified,payload};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else global.FinalizedClaims = api;
})(globalThis);
