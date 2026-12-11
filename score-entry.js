/* Shared score entry. Tournament game count is independent of side-event scoring. */
function scores() {
  const root = $('central');
  const count = sessionGameCount();
  const laneCount = data.laneCount || 32;
  quickGame = Math.min(quickGame, count - 1);
  root.innerHTML = '<h2>Quick score entry</h2>' +
    '<p>Choose a lane and game. Side events keep their existing rules: Doubles uses Game 2; other side events use Games 1–3.</p>' +
    '<form id="gameCountForm"><label>Games in this session <input id="sessionGameCount" type="number" inputmode="numeric" min="' +
    SIDE_ACTION_GAMES + '" max="' + MAX_SESSION_GAMES + '" step="1" required value="' + count + '"></label>' +
    '<button type="submit">Set game count</button><span id="gameCountMessage" role="status"></span></form>' +
    '<label>Number of lanes <input id="laneCount" type="number" inputmode="numeric" min="1" max="256" value="' + laneCount + '"></label>' +
    '<div id="laneTiles" role="group" aria-label="Lanes" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(76px,1fr));gap:6px;margin:12px 0"></div>' +
    '<details><summary>Assign or change bowler lanes</summary><div id="laneAssignments"></div></details>' +
    '<div id="gameButtons" role="group" aria-label="Games" style="display:flex;flex-wrap:wrap;gap:6px;margin:12px 0"></div>' +
    '<label>Search <input id="scoreSearch11"></label>' +
    '<label><input type="checkbox" id="missing11"> Missing scores only</label><p id="progress11" aria-live="polite"></p>' +
    '<button type="button" id="undo11">Undo last score change</button><button type="button" id="history11">Correction history</button><div id="audit11"></div>' +
    '<div style="overflow-x:auto"><table><thead><tr><th>Bowler</th><th>HDCP</th><th>Scratch</th><th>Total</th></tr></thead><tbody id="quickRows"></tbody></table></div>';

  function laneOf(p) { return Number(p.lane) || 0; }
  const onLane = p => selectedLane === 'all' || laneOf(p) === Number(selectedLane);
  const scoreTotal = (p, g) => scoreAt(p, g) === '' ? '—' : String(Number(scoreAt(p, g)) + Number(p.hc));
  const tiles = ['all', 0, ...Array.from({length:laneCount}, (_, i) => i + 1)].map(lane => {
    const button = document.createElement('button');
    const label = lane === 'all' ? 'All' : lane === 0 ? 'Unassigned' : 'Lane ' + lane;
    const counter = document.createElement('small');
    button.type = 'button';
    button.dataset.lane = String(lane);
    button.style.cssText = 'min-height:58px;margin:0';
    button.append(label, document.createElement('br'), counter);
    button.onclick = () => { selectedLane = String(lane); rows(); };
    $('laneTiles').append(button);
    return {lane, button, counter};
  });
  const gameButtons = Array.from({length:count}, (_, g) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.game11 = String(g);
    button.textContent = 'Game ' + (g + 1);
    button.onclick = () => { quickGame = g; rows(); };
    $('gameButtons').append(button);
    return button;
  });
  function refreshCounts() {
    const perLane = new Map();
    for (const p of data.people) {
      const lane = laneOf(p);
      const totals = perLane.get(lane) || [0, 0];
      totals[1]++;
      if (scoreAt(p, quickGame) !== '') totals[0]++;
      perLane.set(lane, totals);
    }
    const all = [...perLane.values()].reduce(([done, total], [d, t]) => [done + d, total + t], [0, 0]);
    for (const {lane, button, counter} of tiles) {
      const [done, total] = lane === 'all' ? all : perLane.get(lane) || [0, 0];
      counter.textContent = done + '/' + total;
      button.setAttribute('aria-pressed', String(String(lane) === selectedLane));
    }
    const [done, total] = selectedLane === 'all' ? all : perLane.get(Number(selectedLane)) || [0, 0];
    $('progress11').textContent = done + ' / ' + total + ' scores entered for Game ' + (quickGame + 1);
    gameButtons.forEach((button, g) => {
      button.setAttribute('aria-pressed', String(g === quickGame));
    });
  }
  function rows() {
    const g = quickGame;
    const entries = data.people.map((p, i) => ({p, i})).filter(({p}) =>
      onLane(p) && norm(p.name).includes(norm(query)) && (!missing || scoreAt(p, g) === ''));
    $('quickRows').innerHTML = entries.map(({p,i}) =>
      '<tr><td>' + esc(p.name) + '</td><td>' + esc(p.hc) + '</td><td><input type="number" inputmode="numeric" min="0" max="300" step="1" data-i="' +
      i + '" aria-label="' + esc(p.name + ' Game ' + (g + 1) + ' scratch score') + '" value="' + esc(scoreAt(p, g)) +
      '"></td><td>' + scoreTotal(p, g) + '</td></tr>').join('') ||
      '<tr><td colspan="4">' + (missing ? 'No missing scores for this selection.' : 'No bowlers in this selection.') + '</td></tr>';
    refreshCounts();
    const inputs = [...$('quickRows').querySelectorAll('input')];
    inputs.forEach((input, i) => {
      function commit() {
        const p = data.people[Number(input.dataset.i)];
        const old = scoreAt(p, g);
        if (!input.checkValidity()) { input.value = old; return false; }
        if (old !== input.value) {
          logScore(p, g, old, input.value);
          p.scores = sessionScores(p);
          p.scores[g] = input.value;
          if (g < SIDE_ACTION_GAMES) sync(p);
          save();
        }
        if (missing && input.value !== '') rows();
        else {
          input.closest('tr').lastElementChild.textContent = scoreTotal(p, g);
          refreshCounts();
        }
        return true;
      }
      input.onchange = commit;
      input.onkeydown = e => {
        if (!['Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
        e.preventDefault();
        const next = inputs[i + (e.key === 'ArrowUp' ? -1 : 1)]?.dataset.i;
        if (!commit() || next == null) return;
        const target = $('quickRows').querySelector('[data-i="' + next + '"]');
        if (target) { target.focus(); target.select(); }
      };
    });
  }

  $('gameCountForm').onsubmit = e => {
    e.preventDefault();
    const n = $('sessionGameCount').valueAsNumber;
    if (!Number.isInteger(n) || n < SIDE_ACTION_GAMES || n > MAX_SESSION_GAMES) return;
    if (n < count && data.people.some(p => p.scores?.slice(n).some(v => v != null && v !== ''))) {
      $('gameCountMessage').textContent = ' Cannot remove games with saved scores. Clear those scores first.';
      $('sessionGameCount').value = count;
      return;
    }
    if (n < count && data.tournament?.mode === 'tournament' && n < data.tournament.qualifyingGames) {
      $('gameCountMessage').textContent = ' Reduce the qualifying game count in Tournament first.';
      $('sessionGameCount').value = count;
      return;
    }
    if (n === count) return;
    data.gameCount = n;
    for (const p of data.people) p.scores = sessionScores(p, n);
    save();
    scores();
    $('gameCountMessage').textContent = ' Game count saved.';
    $('sessionGameCount').focus();
  };
  $('scoreSearch11').value = query;
  $('scoreSearch11').oninput = e => { query = e.target.value; rows(); };
  $('missing11').checked = missing;
  $('missing11').onchange = e => { missing = e.target.checked; rows(); };
  $('undo11').onclick = () => {
    const a = audit();
    const i = a.findLastIndex(item => item.g < count);
    const last = a[i], p = last && person(last.name);
    if (!p || scoreAt(p, last.g) !== last.v) return alert('No matching score change to undo.');
    if (!confirm('Undo Game ' + (last.g + 1) + ' score for ' + p.name + '? Recheck payouts and manual ties.')) return;
    p.scores = sessionScores(p);
    p.scores[last.g] = last.old;
    if (last.g < SIDE_ACTION_GAMES) sync(p);
    save();
    a.splice(i, 1);
    localStorage.setItem(auditKey, JSON.stringify(a));
    rows();
    $('audit11').replaceChildren();
  };
  $('history11').onclick = () => {
    $('audit11').innerHTML = audit().slice(-30).reverse().map(a =>
      '<p>' + esc(a.name) + ' · Game ' + (a.g + 1) + ': ' + esc(a.old || 'blank') +
      ' → ' + esc(a.v || 'blank') + ' · ' + esc(a.time) + '</p>').join('') || 'No changes recorded.';
  };
  $('laneCount').onchange = e => {
    const n = e.target.valueAsNumber;
    if (!e.target.checkValidity() || !Number.isInteger(n) || data.people.some(p => laneOf(p) > n)) {
      alert('Choose a valid lane count that includes all assigned lanes.');
      e.target.value = laneCount;
      return;
    }
    data.laneCount = n;
    selectedLane = 'all';
    save();
    scores();
  };
  $('laneAssignments').innerHTML = data.people.map((p, i) =>
    '<label>' + esc(p.name) + ' <input type="number" inputmode="numeric" min="0" max="' + laneCount +
    '" step="1" data-lane-person="' + i + '" value="' + laneOf(p) + '"> (0 = unassigned)</label>').join('');
  $('laneAssignments').querySelectorAll('input').forEach(input => input.onchange = () => {
    const p = data.people[Number(input.dataset.lanePerson)];
    if (!input.checkValidity() || input.value === '') { input.value = laneOf(p); return; }
    p.lane = Number(input.value);
    save();
    rows();
  });
  rows();
}
