/* Use the same roster, session settings, scores, and local/host backups as side action. */
function tournamentOptions() {
  return {state: data.tournament, people: data.people, gameCount: sessionGameCount(), scoreAt};
}
function renderTournament() {
  Tournament.render($('tournament'), {
    ...tournamentOptions(),
    onChange(next) {
      data.tournament = next;
      save();
      renderTournament();
      publishLocal();
    }
  });
}
