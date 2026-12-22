'use strict';

const el = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const eventRoute = params.has('board'), eventId = params.get('board');
const localPreview = !eventRoute && params.get('local') === '1';
const isPrint = params.get('print') === '1';
const boardKey = 'sideaction-v10-public';
const themeKey = 'sideaction-theme13';
let board = null;
let boardSignature = null;

function node(tag, text, className) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (className) n.className = className;
  return n;
}
const list = values => Array.isArray(values) ? values : [];
const validScore = value => value !== '' && value != null && Number.isFinite(Number(value));
const shown = (value, blank = '—') => validScore(value) ? String(value) : blank;
const hasName = (value, query) => !query || String(value ?? '').toLowerCase().includes(query);
function storage(key) {
  try { return localStorage.getItem(key); }
  catch { return null; }
}
function setTheme() {
  const light = storage(themeKey) === 'light';
  document.documentElement.classList.toggle('light', light);
  el('theme13').textContent = light ? 'Dark mode' : 'Light mode';
}
el('theme13').onclick = () => {
  try {
    localStorage.setItem(themeKey, document.documentElement.classList.contains('light') ? 'dark' : 'light');
    setTheme();
  } catch {
    const light = document.documentElement.classList.toggle('light');
    el('theme13').textContent = light ? 'Dark mode' : 'Light mode';
  }
};
el('print').onclick = () => window.print();
setTheme();

function card(title) {
  const n = node('article', null, 'card');
  n.append(node('h3', title));
  return n;
}
function empty(message) { return node('p', message, 'empty'); }
function textList(lines) {
  const l = node('ul', null, 'list');
  for (const line of lines) l.append(node('li', line));
  return l;
}
function setOptions(select, options) {
  const current = select.value;
  const signature = JSON.stringify(options);
  if (select.dataset.options === signature) return;
  select.dataset.options = signature;
  select.replaceChildren(...options.map(([value, label]) => {
    const opt = node('option', label);
    opt.value = value;
    return opt;
  }));
  if (options.some(([value]) => value === current)) select.value = current;
}

function bracketCard(name, brackets, query) {
  const n = card(name);
  let visible = 0;
  list(brackets).forEach((bracket, index) => {
    const rounds = list(bracket).map(list);
    if (query && !rounds.flat().some(m => hasName(m.a, query) || hasName(m.b, query))) return;
    const group = node('details');
    group.dataset.bracket = name + '|' + index;
    group.open = visible === 0 || isPrint;
    const final = rounds.at(-1)?.[0];
    const result = final?.split ? ' · Final split' : final?.w ? ' · Winner: ' + final.w : '';
    group.append(node('summary', 'Bracket ' + (index + 1) + result));
    const grid = node('div', null, 'bracket');
    grid.tabIndex = 0;
    grid.setAttribute('role', 'region');
    grid.setAttribute('aria-label', name + ' bracket ' + (index + 1) + ' rounds');
    rounds.forEach((round, g) => {
      const game = name.includes('Reverse') ? rounds.length - g : g + 1;
      const column = node('div', null, 'round');
      column.append(node('h4', 'Game ' + game));
      round.forEach(match => {
        const box = node('div', null, 'match' + (g === rounds.length - 1 && (match.w || match.split) ? ' won' : ''));
        const handicap = name.startsWith('Handicap ');
        for (const [bowler, scratch, adjusted] of [[match.a, match.sa, match.ha], [match.b, match.sb, match.hb]]) {
          const line = node('div', null, 'line');
          const score = handicap && validScore(adjusted) ? shown(adjusted) + ' handicap'
            : handicap && validScore(scratch) ? shown(scratch) + ' scratch' : shown(scratch);
          line.append(node('span', bowler || 'Pending'), node('strong', score));
          box.append(line);
        }
        if (match.w || match.split) box.append(node('small', match.split ? 'Split' : 'Winner: ' + match.w));
        column.append(box);
      });
      grid.append(column);
    });
    group.append(node('p', 'Swipe or scroll to see later rounds.', 'hint'), grid);
    n.append(group);
    visible++;
  });
  if (!visible) n.append(empty(query ? 'No matching bowlers.' : 'Awaiting draw or scores.'));
  return n;
}

function resultsCard(name, data, query) {
  if (data?.brackets) return bracketCard(name, data.brackets, query);
  const n = card(name);
  const lines = [];
  if (Array.isArray(data?.teams)) {
    [...data.teams].sort((a, b) => (b.total ?? -1) - (a.total ?? -1)).forEach(team => {
      const names = list(team.names);
      if (!names.some(bowler => hasName(bowler, query))) return;
      lines.push(names.join(' + ') + ' · ' + shown(team.total, 'Pending'));
    });
  } else if (Array.isArray(data)) {
    data.forEach((round, game) => list(round).forEach((entry, i) => {
      if (!hasName(entry.name, query)) return;
      const label = game === 3 && name.includes('Series') ? 'Series' : 'Game ' + (game + 1);
      lines.push(label + ' · ' + (i + 1) + '. ' + entry.name + ' · ' + shown(entry.score, 'Pending') + (entry.status ? ' · ' + entry.status : ''));
    }));
  }
  if (lines.length) n.append(textList(lines));
  else n.append(empty(query ? 'No matching bowlers.' : 'Awaiting draw or scores.'));
  return n;
}

function bowlerCard(people, query) {
  const n = card('Bowler scores');
  const rows = list(people).filter(p => hasName(p.name, query));
  for (const person of rows) {
    const row = node('div', null, 'score-person');
    row.append(node('strong', person.name));
    const games = node('div', null, 'games');
    list(person.scores).forEach((score, game) => {
      const chip = node('div', null, 'game');
      chip.append(node('span', 'Game ' + (game + 1)), node('strong', shown(score)));
      games.append(chip);
    });
    row.append(games);
    n.append(row);
  }
  if (!rows.length) n.append(empty(query ? 'No matching bowlers.' : 'No scores posted yet.'));
  return n;
}

function tournamentCard(tournament, query) {
  const n = card(tournament.name || 'Tournament standings');
  const format = tournament.format === 'match' ? 'Qualifying & match play' : 'Sweeper';
  const scoreType = tournament.scoring === 'handicap' ? 'Handicap' : 'Scratch';
  const games = Number(tournament.qualifyingGames);
  n.append(node('p', format + ' · ' + scoreType + (games > 0 ? ' · ' + games + ' qualifying games' : ''), 'hint'));
  const standings = list(tournament.standings).filter(entry => hasName(entry.name, query));
  if (standings.length) {
    n.append(node('h4', 'Standings'), textList(standings.map(entry => {
      const rank = entry.place == null ? '' : entry.place + '. ';
      const scratch = validScore(entry.scratch) && scoreType === 'Handicap' ? ' (scratch ' + entry.scratch + ')' : '';
      const scores = list(entry.scores);
      return rank + entry.name + ' · ' + shown(entry.total,'Pending') + scratch +
        (scores.length ? ' · ' + scores.map(score => shown(score)).join(' / ') : '');
    })));
  }
  const matches = [];
  list(tournament.matchRounds).forEach((round, index) => list(round).forEach(match => {
    if (!hasName(match.a, query) && !hasName(match.b, query)) return;
    const style = match.bye ? ' · Bye' : ' vs ' + (match.b || 'Pending') + ' (' + shown(match.scoreB) + ')';
    matches.push('Round ' + (index + 1) + ' · ' + (match.a || 'Pending') + ' (' + shown(match.scoreA) + ')' + style +
      (match.winner ? ' · Winner: ' + match.winner : ''));
  }));
  if (matches.length) n.append(node('h4','Match play'), textList(matches));
  const payouts = list(tournament.payouts).filter(entry => hasName(entry.name, query) && validScore(entry.amount));
  if (payouts.length) n.append(node('h4','Payouts'), textList(payouts.map(entry =>
    (entry.place == null ? '' : entry.place + '. ') + entry.name + ' · $' + (Number(entry.amount) / 100).toFixed(2)
  )));
  if (!standings.length && !matches.length && !payouts.length) n.append(empty(query ? 'No matching bowlers.' : 'Waiting for tournament scores.'));
  return n;
}

let selectedEvent = '';
let eventOptionsSignature;
function eventFilters(options) {
  const group = el('event');
  if (!options.some(([value]) => value === selectedEvent)) selectedEvent = '';
  const signature = JSON.stringify(options);
  if (signature !== eventOptionsSignature) {
    const focused = group.contains(document.activeElement) ? document.activeElement.dataset.event : undefined;
    const buttons = options.map(([value, label]) => {
      const button = node('button', label);
      button.type = 'button';
      button.dataset.event = value;
      button.addEventListener('click', () => { selectedEvent = value; renderResults(); });
      return button;
    });
    group.replaceChildren(...buttons);
    if (focused !== undefined) (buttons.find(button => button.dataset.event === focused) || buttons[0])?.focus();
    eventOptionsSignature = signature;
  }
  for (const button of group.children) button.setAttribute('aria-pressed', String(button.dataset.event === selectedEvent));
}
function renderResults() {
  if (!board) return;
  const query = el('search').value.trim().toLowerCase();
  const events = Object.entries(board.events || {});
  const tournament = board.tournament;
  const extras = tournament && typeof tournament === 'object' ? [['__tournament', tournament.name || 'Tournament standings']] : [];
  eventFilters([['', 'All events'], ...extras, ...events.map(([name]) => [name, name]), ['__bowlers', 'Bowler scores']]);
  const out = el('out');
  const remembered = new Map([...out.querySelectorAll('[data-bracket]')].map(bracket => [bracket.dataset.bracket, [bracket.open, bracket.querySelector('.bracket').scrollLeft]]));
  const parts = [];
  if (extras.length && (!selectedEvent || selectedEvent === '__tournament')) parts.push(tournamentCard(tournament, query));
  for (const [name, data] of events) {
    if (!selectedEvent || name === selectedEvent) parts.push(resultsCard(name, data, query));
  }
  if (!selectedEvent || selectedEvent === '__bowlers') parts.push(bowlerCard(board.people, query));
  out.replaceChildren(...parts);
  for (const bracket of out.querySelectorAll('[data-bracket]')) {
    const record = remembered.get(bracket.dataset.bracket);
    if (record && !query && !isPrint) {
      bracket.open = record[0];
      bracket.querySelector('.bracket').scrollLeft = record[1];
    }
  }
}

function stats12(sessions, period = 'All-time', now = new Date()) {
  const rows = new Map();
  const start = period === 'Monthly' ? new Date(now.getFullYear(), now.getMonth(), 1)
    : period === 'Yearly' ? new Date(now.getFullYear(), 0, 1)
    : period === 'Seasonal' ? new Date(now.getFullYear() - (now.getMonth() < 8 ? 1 : 0), 8, 1) : null;
  for (const session of sessions) {
    if (start && new Date(session.date) < start) continue;
    for (const p of list(session.people)) {
      const id = String(p.id ?? p.name);
      if (!rows.has(id)) rows.set(id, {id, name:p.name, games:0, sum:0, high:0, series:0, sessions:0, wins:0, second:0, by:{}, history:[]});
      const row = rows.get(id);
      const all = list(p.scores).filter(validScore).map(Number);
      const series = list(p.scores).slice(0, 3);
      row.games += all.length;
      row.sum += all.reduce((sum, v) => sum + v, 0);
      row.high = Math.max(row.high, ...all, 0);
      if (series.length === 3 && series.every(validScore)) row.series = Math.max(row.series, series.reduce((sum, v) => sum + Number(v), 0));
      row.sessions++;
      row.history.push({date: session.date, scores: list(p.scores)});
      for (const [kind, wins] of Object.entries(p.wins || {})) {
        row.by[kind] = (row.by[kind] || 0) + Number(wins);
        row.wins += Number(wins);
      }
      row.second += Number(p.second || 0);
    }
  }
  return [...rows.values()].map(row => ({...row, average: row.games ? row.sum / row.games : 0}));
}
function valueBy(row, category) {
  return category === 'Overall wins' ? row.wins : category === 'High game' ? row.high
    : category === 'High series' ? row.series : category === 'Average' ? row.average : row.by[category] || 0;
}
function badges(row, history) {
  const sum = pattern => Object.entries(row.by).filter(([key]) => pattern.test(key)).reduce((n, [,w]) => n + w, 0);
  const regular = sum(/^(Scratch|Handicap) Brackets$/), reverse = sum(/Reverse Brackets/);
  const doubles = sum(/Doubles/), eliminator = sum(/Eliminator/);
  const best = Math.max(0, ...history.flatMap(s => list(s.people).filter(p => String(p.id ?? p.name) === row.id).map(p => Object.entries(p.wins || {}).filter(([k]) => /Brackets/.test(k)).reduce((a,[,w]) => a + Number(w), 0))));
  return [['First Strike',row.wins,1],['On Fire',best,3],['Bracket King',regular,25],['Dynamic Duo',doubles,5],['Survivor',eliminator,1],['Reverse Master',reverse,10],['Perfect Game',row.high,300],['800 Club',row.series,800],['Veteran',row.sessions,50],['Rising Star',row.wins,10],['All-Rounder',[regular,reverse,doubles,eliminator,sum(/High Game/)].filter(Boolean).length,5],['The Legend',row.wins,100]];
}
function renderStats() {
  const history = list(board?.history);
  const rows = stats12(history);
  const category = el('category'), profile = el('profile');
  const categories = ['Overall wins','High game','High series','Average',...new Set(rows.flatMap(r => Object.keys(r.by)))];
  setOptions(category, categories.map(name => [name,name]));
  setOptions(profile, [['','Select bowler'], ...rows.map(r => [r.id,r.name])]);
  const ranks = stats12(history, el('period').value)
    .filter(row => category.value !== 'Average' || row.games >= 15)
    .map(row => ({...row, value: valueBy(row, category.value)})).filter(r => r.value > 0)
    .sort((a,b) => b.value - a.value || a.name.localeCompare(b.name));
  const ranking = el('ranking'), lines = node('ul', null, 'list card');
  ranks.forEach((row, i) => {
    const item = node('li', null, 'rank');
    const rank = i === 0 || ranks[i - 1].value !== row.value ? i + 1 : Number(lines.lastChild.dataset.rank);
    item.dataset.rank = rank;
    const b = node('button', rank + '. ' + row.name);
    b.type = 'button';
    b.onclick = () => {
      profile.value = row.id;
      renderStats();
      el('profileDetail').focus();
    };
    item.append(b, node('strong', category.value === 'Average' ? row.value.toFixed(2) : row.value));
    lines.append(item);
  });
  ranking.replaceChildren(ranks.length ? lines : empty('No qualifying finalized results yet.'));
  const detail = el('profileDetail'), person = rows.find(r => r.id === profile.value);
  detail.replaceChildren();
  detail.tabIndex = -1;
  if (person) {
    const summary = card(person.name);
    summary.append(textList([
      person.sessions + ' sessions · ' + person.games + ' games · ' + person.wins + ' wins · ' + person.second + ' second places',
      'Average ' + person.average.toFixed(2) + ' · High game ' + person.high + ' · High series ' + person.series,
      ...Object.entries(person.by).map(([kind, count]) => kind + ': ' + count + ' wins')
    ]));
    const achievement = node('div', null, 'achievements');
    const awards = badges(person, history);
    for (const [name, progress, target] of awards) {
      const box = node('div', null, 'achievement' + (progress >= target ? ' earned' : ''));
      const bar = node('progress');
      bar.max = target;
      bar.value = Math.min(progress, target);
      bar.setAttribute('aria-label', name);
      box.append(node('strong', name), node('span', Math.min(progress, target) + ' / ' + target), bar);
      achievement.append(box);
    }
    const awardCard = card('Achievements · ' + awards.filter(([,progress,target]) => progress >= target).length + '/12');
    awardCard.append(achievement);
    const scores = card('Session history');
    scores.append(textList(person.history.map(session => new Date(session.date).toLocaleDateString() + ': ' + session.scores.map(score => shown(score)).join(' / '))));
    detail.append(summary, awardCard, scores);
  }
  const honor = [];
  for (const session of history) for (const person of list(session.people)) {
    const date = new Date(session.date).toLocaleDateString();
    const scores = list(person.scores);
    scores.forEach((score, game) => {
      if (Number(score) === 300) honor.push(person.name + ' · 300 game ' + (game + 1) + ' · ' + date);
    });
    const firstThree = scores.slice(0,3);
    if (firstThree.length === 3 && firstThree.every(validScore)) {
      const series = firstThree.reduce((sum, v) => sum + Number(v), 0);
      if (series >= 800) honor.push(person.name + ' · ' + series + ' series · ' + date);
    }
  }
  el('hall').replaceChildren(honor.length ? textList(honor) : empty('No 300 games or 800 series recorded yet.'));
}

function showBoard(next) {
  const signature = JSON.stringify(next);
  if (signature === boardSignature) return;
  boardSignature = signature;
  board = next;
  if (eventRoute) el('board-title').textContent = next?.title || 'Event results';
  if (!next) {
    eventFilters([]);
    renderStats();
    el('out').replaceChildren(empty(localPreview ? 'Open the preview from the host’s Session tools after entering scores.' : 'Results appear here once the host publishes them.'));
    return;
  }
  renderResults();
  renderStats();
}
function setStatus(message) {
  if (el('status').textContent !== message) el('status').textContent = message;
}
function updateLocal() {
  let snapshot = null;
  try {
    const parsed = JSON.parse(storage(boardKey));
    if (parsed && typeof parsed.events === 'object' && Array.isArray(parsed.people)) snapshot = parsed;
  } catch { /* Invalid local snapshot has no results to display. */ }
  showBoard(snapshot);
  setStatus(snapshot ? 'Local preview · visible only in this browser' : 'Local preview · waiting for scores');
}
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
}
async function updatePublic() {
  try {
    const result = await cloud.from('live_board').select('payload').eq('id',1).maybeSingle();
    if (result.error) throw result.error;
    const snapshot = result.data?.payload ?? null;
    showBoard(snapshot);
    const published = snapshot?.updated ? new Date(snapshot.updated) : null;
    const when = published && Number.isFinite(published.valueOf()) ? ' · ' + published.toLocaleString([], {dateStyle:'medium', timeStyle:'short'}) : '';
    setStatus(snapshot ? 'Published results' + when : 'Waiting for the host to publish results');
  } catch {
    setStatus(board ? 'Unable to refresh · showing the last published results' : 'Published results are temporarily unavailable');
  }
}
el('search').addEventListener('input', renderResults);
for (const key of ['period','category','profile']) el(key).addEventListener('change', renderStats);
window.addEventListener('beforeprint', () => {
  document.querySelectorAll('[data-bracket]').forEach(details => {
    details.dataset.openBeforePrint = String(details.open);
    details.open = true;
  });
});
window.addEventListener('afterprint', () => {
  document.querySelectorAll('[data-open-before-print]').forEach(details => {
    details.open = details.dataset.openBeforePrint === 'true';
    delete details.dataset.openBeforePrint;
  });
});
(async () => {
  if (localPreview) {
    updateLocal();
    window.addEventListener('storage', event => { if (event.key === boardKey || event.key === null) updateLocal(); });
  } else {
    try {
      const {config,stagingAccountsReady} = await import('./accounts-config.mjs');
      if (eventRoute) {
        const {isEventBoardId,SUPABASE_BOARD_SDK} = await import('./event-boards.mjs');
        // Named event links never silently fall back to the old shared league board.
        if (!isEventBoardId(eventId) || params.getAll('board').length !== 1)
          return setStatus('This event results link is not valid.');
        if (!stagingAccountsReady() || config.enableEventBoards !== true)
          return setStatus('Individual event results are unavailable here.');
        const {createClient} = await import(SUPABASE_BOARD_SDK);
        const guest = createClient(config.supabaseUrl,config.supabasePublishableKey,{
          auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}
        });
        // Current event only: do not imply that this board contains private or historical stats.
        for (const id of ['leaderboards','hall13']) {
          el(id).hidden = true;
          document.querySelector('.jump a[href="#' + id + '"]').hidden = true;
        }
        const updateEvent = async () => {
          try {
            const {data,error} = await guest.rpc('sa_read_event_board',{p_board_id:eventId});
            if (error) throw error;
            showBoard(data ?? null);
            const when = data ? new Date(data.updated).toLocaleString([], {dateStyle:'medium', timeStyle:'short'}) : '';
            setStatus(data ? 'Published event results · ' + when : 'No public results for this event.');
          } catch {
            setStatus(board ? 'Unable to refresh · showing the last published results' : 'Event results are temporarily unavailable.');
          }
        };
        await updateEvent();
        if (!isPrint) setInterval(updateEvent,5000);
      } else if (config.enabled) {
        setStatus('Open an event results link from its director.');
        el('out').replaceChildren(empty('No sign-in is needed to view a published event.'));
      } else {
        // The established printed league QR still resolves here without a board ID.
        await loadScript('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2');
        await loadScript('cloud.js');
        await updatePublic();
        if (!isPrint) setInterval(updatePublic, 5000);
      }
    } catch { setStatus('Published results are temporarily unavailable'); }
  }
  if (isPrint) window.print();
})();
