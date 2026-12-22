/* Complimentary slots remain eligible but do not pay into the prize fund. */
function compedDoublesSlots(p) {
  const entries = Number(p.d)||0, comped = p.doublesComp;
  return Number.isInteger(comped) && comped > 0 ? Math.min(entries,comped) : 0;
}
function doublesCompTotals(people, fee) {
  const cents = Math.round(Number(fee||0)*100);
  const counts = people.reduce((n,p)=>[n[0]+(Number(p.d)||0),n[1]+compedDoublesSlots(p)],[0,0]);
  return {nominal:counts[0]*cents,waived:counts[1]*cents,charged:(counts[0]-counts[1])*cents};
}
