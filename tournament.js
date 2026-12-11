/* SideAction HQ: optional tournament workflow; side-action setup and scoring are unchanged. */
(function (global) {
  'use strict';
  const MAX_ROSTER_CUT = 32;
  const MAX_GAMES = 30;
  const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
  const dollars = cents => usd.format(cents / 100);
  const cutSizes = [2, 4, 8, 16, MAX_ROSTER_CUT];
  const nameOrder = (a, b) => a.name.localeCompare(b.name, 'en-US') || a.id.localeCompare(b.id, 'en-US');
  function integer(x, lo, hi) {
    if (typeof x !== 'number' && (typeof x !== 'string' || !/^\d+$/.test(x.trim()))) return null;
    const n = Number(x);
    return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
  }

  function settings(raw, gameCount) {
    const max = integer(gameCount, 1, MAX_GAMES) ?? 3;
    raw = raw && typeof raw === 'object' ? raw : {};
    return {
      mode: raw.mode === 'tournament' ? 'tournament' : 'side-action',
      name: typeof raw.name === 'string' ? raw.name.trim().slice(0, 100) : '',
      format: raw.format === 'match' ? 'match' : 'sweeper',
      scoring: raw.scoring === 'handicap' ? 'handicap' : 'scratch',
      qualifyingGames: integer(raw.qualifyingGames, 1, MAX_GAMES) ?? max,
      cut: cutSizes.includes(raw.cut) ? raw.cut : 8,
      prizes: Array.isArray(raw.prizes) && raw.prizes.length <= MAX_ROSTER_CUT &&
        raw.prizes.every(n => Number.isInteger(n) && n >= 0 && n <= 99999999) ? raw.prizes : [],
      draw: raw.draw && Array.isArray(raw.draw.seeds) && raw.draw.seeds.length >= 2 &&
        raw.draw.seeds.length <= MAX_ROSTER_CUT && typeof raw.draw.fingerprint === 'string' ? raw.draw : null,
      matches: raw.matches && typeof raw.matches === 'object' ? raw.matches : {}
    };
  }

  function parsePrizes(text) {
    if (!text.trim()) return [];
    const parts = text.split(',');
    if (parts.length > MAX_ROSTER_CUT) throw Error('Enter no more than 32 places.');
    return parts.map(raw => {
      const m = raw.trim().match(/^\$?(\d{1,6})(?:\.(\d{1,2}))?$/);
      if (!m) throw Error('Enter comma-separated dollar amounts, such as 100, 60, 40. Use 0 for an unpaid place.');
      return Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0'));
    });
  }

  function bowlers(people, config, scoreAt = (p, g) => p.scores?.[g]) {
    const seen = new Set(), rows = [];
    for (const p of people || []) {
      const name = typeof p.name === 'string' ? p.name.trim() : '';
      const id = name.toLowerCase();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const handicap = integer(p.hc, 0, 1000000) ?? 0;
      const scores = Array.from({length: config.qualifyingGames}, (_, g) => integer(scoreAt(p, g), 0, 300));
      const played = scores.filter(x => x !== null).length;
      const scratch = played === scores.length ? scores.reduce((a, b) => a + b, 0) : null;
      const total = scratch === null ? null : scratch + (config.scoring === 'handicap' ? handicap * scores.length : 0);
      rows.push({id, name, handicap, scores, played, scratch, total, place: null});
    }
    rows.sort((a, b) => (b.total ?? -1) - (a.total ?? -1) || nameOrder(a, b));
    rows.forEach((row, i) => {
      if (row.total !== null) row.place = i && rows[i-1].total === row.total ? rows[i-1].place : i + 1;
    });
    return rows;
  }

  function fingerprint(config, rows) {
    return JSON.stringify([config.scoring, config.qualifyingGames, config.cut,
      rows.slice().sort(nameOrder).map(r => [r.id, r.name, r.handicap, r.scores])]);
  }

  function qualifyingGroups(rows, cut) {
    if (rows.length < 2 || rows.some(x => x.total === null)) return [];
    const groups = [];
    for (let i = 0; i < Math.min(cut, rows.length);) {
      let j = i + 1;
      while (j < rows.length && rows[j].total === rows[i].total) j++;
      groups.push({rows: rows.slice(i, j), from: i + 1, to: j});
      i = j;
    }
    return groups;
  }

  function makeDraw(config, rows, tieOrders = {}) {
    const groups = qualifyingGroups(rows, config.cut);
    if (!groups.length) throw Error('At least two bowlers and all qualifying scores are required.');
    const ordered = groups.flatMap(group => {
      if (group.rows.length === 1) return group.rows;
      const ids = tieOrders[group.from] || [];
      const members = new Map(group.rows.map(r => [r.id, r]));
      if (ids.length !== members.size || new Set(ids).size !== ids.length || ids.some(id => !members.has(id)))
        throw Error('Record the roll-off order for every tie that affects the cut or seeding.');
      return ids.map(id => members.get(id));
    });
    return {seeds: ordered.slice(0, config.cut).map((r, i) =>
      ({id: r.id, name: r.name, handicap: r.handicap, seed: i + 1})),
      fingerprint: fingerprint(config, rows)};
  }

  function seedPositions(n) {
    let result = [1];
    while (result.length < n) {
      const sum = result.length * 2 + 1;
      result = result.flatMap(x => [x, sum - x]);
    }
    return result;
  }

  function gameResult(a, b, record, scoring) {
    if (!record || record.a !== a.id || record.b !== b.id) return null;
    const scratchA = integer(record.scratchA, 0, 300), scratchB = integer(record.scratchB, 0, 300);
    if (scratchA === null || scratchB === null) return null;
    const scoreA = scratchA + (scoring === 'handicap' ? a.handicap : 0);
    const scoreB = scratchB + (scoring === 'handicap' ? b.handicap : 0);
    const winner = scoreA > scoreB ? a : scoreB > scoreA ? b : record.rolloff === a.id ? a : record.rolloff === b.id ? b : undefined;
    return {scratchA, scratchB, scoreA, scoreB, winner, rolloff: scoreA === scoreB && !!winner};
  }

  function matchRounds(config) {
    if (!config.draw) return [];
    const seeds = config.draw.seeds, order = seedPositions(seeds.length);
    let players = order.map(n => seeds[n - 1] ?? null), roundNumber = 0, rounds = [];
    while (players.length > 1) {
      const matches = [];
      for (let i = 0; i < players.length; i += 2) {
        const a = players[i], b = players[i+1], number = i/2, id = roundNumber + ':' + number;
        const pending = a === undefined || b === undefined;
        const bye = !pending && !!(a || b) && !(a && b);
        const result = a && b ? gameResult(a, b, config.matches[id], config.scoring) : null;
        const winner = pending ? undefined : bye ? a || b : a && b ? result?.winner : null;
        matches.push({id, round:roundNumber, number, a, b, winner, bye, pending, result});
      }
      rounds.push(matches);
      players = matches.map(m => m.winner);
      roundNumber++;
    }
    return rounds;
  }

  function matchRecord(config, match, scratchA, scratchB, rolloff) {
    if (!match?.a || !match?.b) throw Error('Both bowlers must be known before entering scores.');
    const record = {a:match.a.id, b:match.b.id, scratchA:integer(scratchA, 0, 300), scratchB:integer(scratchB, 0, 300), rolloff};
    if (record.scratchA === null || record.scratchB === null) throw Error('Enter both scratch games, 0 to 300.');
    const result = gameResult(match.a, match.b, record, config.scoring);
    if (!result.winner) throw Error('This match is tied. Record the roll-off winner.');
    if (!result.rolloff) record.rolloff = '';
    return record;
  }

  function updateMatch(config, match, record) {
    const matches = {...config.matches, [match.id]:record};
    const rounds = matchRounds(config);
    let n = match.number;
    for (let r = match.round + 1; r < rounds.length; r++) {
      n = Math.floor(n / 2);
      delete matches[r + ':' + n];
    }
    return {...config, matches};
  }

  function finishingPlaces(rounds) {
    const final = rounds.at(-1)?.[0];
    if (!final?.winner || !final.a || !final.b) return [];
    const other = m => m.winner.id === m.a.id ? m.b : m.a;
    const out = [{...final.winner, place:1}, {...other(final), place:2}];
    for (let r = rounds.length - 2; r >= 0; r--) {
      const losers = rounds[r].filter(m => m.a && m.b && m.winner).map(other).sort(nameOrder);
      const place = out.length + 1;
      out.push(...losers.map(x => ({...x, place})));
    }
    return out;
  }

  function payouts(rows, prizes) {
    const split = [];
    for (let i = 0; i < rows.length;) {
      let end = i + 1;
      while (end < rows.length && rows[end].place === rows[i].place) end++;
      const group = rows.slice(i, end).sort(nameOrder);
      const pool = prizes.slice(i, end).reduce((a, b) => a + b, 0);
      group.forEach((r, j) => {
        const amount = Math.floor(pool / group.length) + (j < pool % group.length ? 1 : 0);
        if (amount) split.push({place:r.place, name:r.name, amount});
      });
      i += group.length;
    }
    return split;
  }

  function model(options) {
    const config = settings(options.state, options.gameCount);
    const standings = bowlers(options.people, config, options.scoreAt);
    const stale = config.draw && config.draw.fingerprint !== fingerprint(config, standings);
    const rounds = config.format === 'match' && !stale ? matchRounds(config) : [];
    const finish = config.format === 'match' ? finishingPlaces(rounds) : standings.every(x => x.total !== null) ? standings : [];
    return {config, standings, stale, rounds, finish, awards:payouts(finish, config.prizes)};
  }

  function publicResults(options) {
    const m = model(options), {config} = m;
    if (config.mode !== 'tournament') return null;
    return {
      name: config.name || 'Tournament', format: config.format, scoring: config.scoring, qualifyingGames: config.qualifyingGames,
      standings: m.standings.map(({place,name,scores,total,scratch}) => ({place,name,scores,total,scratch})),
      matchRounds: m.rounds.map(r => r.map(x => ({
        a:x.a?.name ?? null, b:x.b?.name ?? null, scoreA:x.result?.scoreA ?? null, scoreB:x.result?.scoreB ?? null,
        winner:x.winner?.name ?? null, bye:x.bye
      }))),
      payouts:m.awards
    };
  }

  function render(root, options) {
    const doc = root.ownerDocument, m = model(options), {config} = m;
    const update = next => options.onChange(next);
    const elem = (tag, text, attrs = {}) => {
      const node = doc.createElement(tag);
      if (text != null) node.textContent = text;
      for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
      return node;
    };
    const button = (label, onClick, attrs = {}) => {
      const el = elem('button', label, {type:'button', ...attrs});
      el.addEventListener('click', onClick);
      return el;
    };
    const input = (value, attrs) => {
      const el = elem('input', null, attrs);
      el.value = value ?? '';
      return el;
    };
    const select = (value, values, attrs = {}) => {
      const el = elem('select', null, attrs);
      for (const [v, label] of values) el.append(elem('option', label, {value:v}));
      el.value = value ?? '';
      return el;
    };
    const label = (text, control) => { const el = elem('label', text + ' '); el.append(control); return el; };
    const note = text => elem('p', text);
    function table(headings, rows, title) {
      const shell = elem('div', null, {style:'overflow-x:auto', tabindex:'0', role:'region', 'aria-label':title});
      const t = elem('table'), head = elem('thead'), body = elem('tbody'), hr = elem('tr');
      for (const h of headings) hr.append(elem('th', h, {scope:'col'}));
      head.append(hr);
      for (const row of rows) {
        const tr = elem('tr');
        for (const value of row) tr.append(elem('td', value ?? '—'));
        body.append(tr);
      }
      t.append(head, body);
      shell.append(t);
      return shell;
    }
    function feedback() { return elem('p', null, {role:'status', 'aria-live':'polite'}); }
    function form(submitText, onSubmit) {
      const f = elem('form');
      const submit = elem('button', submitText, {type:'submit'});
      const status = feedback();
      f.addEventListener('submit', event => {
        event.preventDefault();
        status.textContent = '';
        try { onSubmit(); }
        catch (error) { status.textContent = error.message; }
      });
      return {f, submit, status};
    }

    root.replaceChildren(elem('h2', 'Tournament management'));
    const active = config.mode === 'tournament';
    root.append(note(active ? 'Tournament mode is on. Side events remain separate and keep their original rules.' :
      'Side action only. Enable tournament mode to run qualifying, standings, optional match play, and a separate payout plan.'),
    button(active ? 'Switch to side action only' : 'Enable tournament mode',
      () => update({...config, mode:active ? 'side-action' : 'tournament'})));
    if (!active) return;

    const setup = elem('article');
    setup.append(elem('h3', 'Tournament setup'));
    const maxGames = integer(options.gameCount, 1, MAX_GAMES) ?? 3;
    let nm = input(config.name, {maxlength:'100', placeholder:'Tournament name'});
    let format = select(config.format, [['sweeper','Sweeper / standings only'], ['match','Qualifying + single elimination']]);
    let scoring = select(config.scoring, [['scratch','Scratch'], ['handicap','Handicap per game']]);
    let count = input(config.qualifyingGames, {type:'number', min:'1', max:maxGames, step:'1', required:'', inputmode:'numeric'});
    let cut = select(config.cut, cutSizes.map(x => [x,'Top ' + x]));
    let prizes = input(config.prizes.map(x => (x/100).toFixed(2)).join(', '), {placeholder:'100, 60, 40', maxlength:'500'});
    let setupForm = form('Save tournament setup', () => {
      const newCount = config.draw ? config.qualifyingGames : integer(count.value, 1, maxGames);
      if (!newCount) throw Error('Set the session game count in Quick Score Entry first.');
      const newPrizes = parsePrizes(prizes.value);
      update({...config, name:nm.value.trim(), format:format.value, scoring:scoring.value,
        qualifyingGames:newCount, cut:Number(cut.value), prizes:newPrizes});
    });
    for (const ctl of [format, scoring, count, cut]) ctl.disabled = !!config.draw;
    setupForm.f.append(label('Tournament name', nm), label('Format', format), label('Scoring', scoring),
      label('Qualifying games', count));
    const cutField = label('Match play cut', cut);
    cutField.hidden = format.value !== 'match';
    format.addEventListener('change', () => { cutField.hidden = format.value !== 'match'; });
    setupForm.f.append(cutField, label('Prize amounts by place ($)', prizes), setupForm.submit, setupForm.status);
    setup.append(setupForm.f, note('Game count uses the Quick Score Entry session setting. Prizes are a plan only; no money is moved.'));
    if (config.draw) setup.append(note('Match play is seeded. Clear the bracket to change format, scoring, qualifying games, or cut.'));
    root.append(setup);

    const standings = elem('article');
    const completed = m.standings.filter(x => x.total !== null).length;
    standings.append(elem('h3', config.format === 'match' ? 'Qualifying standings' : 'Sweeper standings'),
      note(config.qualifyingGames + ' games · ' + completed + '/' + m.standings.length + ' complete' +
        (config.scoring === 'handicap' ? ' · Handicap applied per game' : ' · Scratch')));
    if (config.qualifyingGames > maxGames) standings.append(note('Increase the game count in Quick Score Entry to enter all qualifying scores.'));
    if (!m.standings.length) standings.append(note('Register bowlers on the host page to see standings.'));
    else standings.append(table(['Place', 'Bowler', ...Array.from({length:config.qualifyingGames}, (_,g) => 'G' + (g+1)),
      'Scratch total', ...(config.scoring === 'handicap' ? ['With handicap'] : [])],
    m.standings.map(r => [r.place, r.name, ...r.scores, r.scratch, ...(config.scoring === 'handicap' ? [r.total] : [])]), 'Tournament standings'));
    root.append(standings);

    if (config.format === 'match') {
      const play = elem('article');
      play.append(elem('h3', 'Match play'), note('High seed plays low seed. If needed, the highest seeds get byes. Tied qualifying results that affect seeding or the cut, and tied matches, require a recorded roll-off.'));
      if (config.draw) {
        play.append(button('Clear bracket and reseed', () => {
          if (doc.defaultView.confirm('Clear all match scores and seeds? Qualifying scores are kept.'))
            update({...config, draw:null, matches:{}});
        }));
        if (m.stale) play.append(note('Qualifying scores or entrants changed after seeding. Clear the bracket and seed again before entering or publishing match results.'));
        else m.rounds.forEach((round, g) => {
          let title = g === m.rounds.length - 1 ? 'Final' : g === m.rounds.length - 2 ? 'Semifinals' : 'Round ' + (g + 1);
          play.append(elem('h4', title));
          for (const x of round) {
            const block = elem('section', null, {style:'margin-block:.75rem;padding:.75rem;border:1px solid #685321;border-radius:6px'});
            const display = player => player === undefined ? 'Winner from prior round' : player ? player.seed + '. ' + player.name : 'Bye';
            block.append(note(display(x.a) + ' vs ' + display(x.b)));
            if (x.bye) block.append(note(x.winner.name + ' advances by bye.'));
            if (x.a && x.b) {
              const a = input(x.result?.scratchA, {type:'number', min:'0', max:'300', step:'1', required:'', inputmode:'numeric'});
              const b = input(x.result?.scratchB, {type:'number', min:'0', max:'300', step:'1', required:'', inputmode:'numeric'});
              const tie = select(config.matches[x.id]?.rolloff || '', [['','Choose if tied'],[x.a.id,x.a.name],[x.b.id,x.b.name]]);
              const matchForm = form(x.winner ? 'Update match result' : 'Record match result', () => {
                const rec = matchRecord(config, x, a.value, b.value, tie.value);
                if (JSON.stringify(rec) === JSON.stringify(config.matches[x.id])) return;
                const next = updateMatch(config, x, rec);
                if (Object.keys(next.matches).length < Object.keys(config.matches).length &&
                  !doc.defaultView.confirm('Changing this result clears any later recorded matches that depend on it. Continue?')) return;
                update(next);
              });
              if (x.winner) block.append(note(x.result.scoreA + '–' + x.result.scoreB + ' · ' +
                x.winner.name + ' advances' + (x.result.rolloff ? ' on roll-off.' : '.')));
              matchForm.f.append(label(x.a.name + ' scratch score', a), label(x.b.name + ' scratch score', b),
                label('Roll-off winner', tie), matchForm.submit, matchForm.status);
              block.append(matchForm.f);
            }
            play.append(block);
          }
        });
      } else {
        const groups = qualifyingGroups(m.standings, config.cut);
        if (!groups.length) play.append(note('Finish entering qualifying scores for at least two bowlers before seeding.'));
        else {
          const ties = {};
          const drawForm = form('Seed match play', () => {
            const orders = Object.fromEntries(Object.entries(ties).map(([k, fields]) => [k, fields.map(x => x.value)]));
            update({...config, draw:makeDraw(config, m.standings, orders), matches:{}});
          });
          for (const group of groups.filter(x => x.rows.length > 1)) {
            const fields = elem('fieldset');
            fields.append(elem('legend', 'Roll-off order · places ' + group.from + '–' + group.to));
            ties[group.from] = group.rows.map((_, i) => {
              const ctl = select('', [['','Choose bowler'], ...group.rows.map(r => [r.id, r.name])], {required:''});
              fields.append(label('Place ' + (group.from + i), ctl));
              return ctl;
            });
            drawForm.f.append(fields);
          }
          drawForm.f.append(drawForm.submit, drawForm.status);
          play.append(drawForm.f);
        }
      }
      root.append(play);
    }

    const payout = elem('article');
    payout.append(elem('h3', 'Tournament payout plan'),
      note(config.format === 'match' ? 'Paid places use match-play finishes. Bowlers eliminated in the same round share the prizes for those places.' :
        'Paid places use completed sweeper standings. Bowlers tied at a place share the prizes for those places.'));
    if (config.prizes.length) payout.append(note('Configured: ' + config.prizes.map((p,i) => '#' + (i+1) + ' ' + dollars(p)).join(' · ')));
    if (m.awards.length) payout.append(table(['Place', 'Bowler', 'Payout'], m.awards.map(r => [r.place, r.name, dollars(r.amount)]), 'Tournament payout plan'));
    else payout.append(note(!config.prizes.length ? 'No prize amounts set.' : m.finish.length ? 'No eligible payable places.' : 'Awaiting final results.'));
    root.append(payout);
  }

  const api = {settings, parsePrizes, bowlers, qualifyingGroups, makeDraw, seedPositions, matchRounds,
    matchRecord, updateMatch, finishingPlaces, payouts, publicResults, render};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else global.Tournament = api;
})(typeof globalThis === 'object' ? globalThis : this);
