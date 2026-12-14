const cloud = supabase.createClient('https://aupgeqambqpxmuhdmadb.supabase.co','sb_publishable_TBAD_eurALcyJlRBjUfv7A_ym2DdO1v');
function publicProjection(p){
 const pick=(o,fields)=>Object.fromEntries(fields.filter(k=>Object.hasOwn(o,k)).map(k=>[k,o[k]]));
 const t=p.tournament;
 const tournament=t&&{
   ...pick(t,['name','format','scoring','qualifyingGames']),
   standings:t.standings.map(x=>pick(x,['place','name','scores','total','scratch'])),
   matchRounds:t.matchRounds.map(r=>r.map(x=>pick(x,['a','b','scoreA','scoreB','winner','bye']))),
   payouts:t.payouts.map(x=>pick(x,['place','name','amount']))
 };
 return {updated:new Date().toISOString(),...(tournament?{tournament}:{}),people:p.people.map(x=>pick(x,['name','scores','entries'])),events:Object.fromEntries(Object.entries(p.events).map(([k,e])=>[k,e.brackets?{brackets:e.brackets.map(b=>b.map(r=>r.map(m=>pick(m,['a','b','w','split','sa','sb','ha','hb']))))}:e.teams?{teams:e.teams.map(t=>pick(t,['names','total']))}:Array.isArray(e)?e.map(r=>r.map(x=>pick(x,['name','score','status']))):{}])),history:(p.history||[]).map(s=>({date:s.date,people:s.people.map(x=>pick(x,['id','name','scores','wins','second','matches','matchWins']))}))};
}
