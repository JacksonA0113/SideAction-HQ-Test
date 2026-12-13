/* Blind Draw Doubles: percentages of gross entry charges, not the prize pool. */
const DEFAULT_DOUBLES_SPLIT = Object.freeze([60, 30, 10]);

function validDoublesSplit(split) {
  return Array.isArray(split) && split.length === 3 &&
    split.every(x => Number.isInteger(x) && x >= 0 && x <= 100) &&
    split[0] > 0 && split[0] >= split[1] && split.reduce((a,b) => a+b, 0) === 100;
}

function doublesPayoutPlan({people, df, doublesSplit}, draw) {
  const key = name => name.trim().toLowerCase();
  const expected = new Map(people.filter(p => p.d).map(p => [key(p.name), Number(p.d)]));
  const pending = reason => ({reason, gross: 0, first: 0, second: 0, host: 0, awards: []});
  if (!expected.size) return pending('');
  const entryCount = [...expected.values()].reduce((a,b) => a+b, 0);
  const cents = Math.round(Number(df) * 100);
  const gross = cents * entryCount;
  if (df == null || String(df).trim() === '' || !Number.isSafeInteger(cents) || cents < 0 ||
      !Number.isSafeInteger(gross) || gross > Math.floor(Number.MAX_SAFE_INTEGER / 100)) {
    return pending('Set the Blind Draw Doubles fee in Payments.');
  }
  if (!validDoublesSplit(doublesSplit)) return pending('Confirm the Blind Draw Doubles payout percentages.');
  if (!draw?.drawn || !Array.isArray(draw.teams)) return pending('Generate the Blind Draw Doubles partner draw.');

  // Check against purchased partners before assigning any money to a draw.
  const remaining = new Map(expected), seen = new Set();
  for (const team of draw.teams) {
    const names = team?.names;
    if (!Array.isArray(names) || names.length !== 2 || names.some(n => typeof n !== 'string')) {
      return pending('The Doubles draw does not match paid entries.');
    }
    const [a,b] = names.map(key).sort(), pair = JSON.stringify([a,b]);
    if (a === b || seen.has(pair) || !(remaining.get(a) > 0) || !(remaining.get(b) > 0)) {
      return pending('The Doubles draw does not match paid entries.');
    }
    seen.add(pair);
    remaining.set(a, remaining.get(a) - 1);
    remaining.set(b, remaining.get(b) - 1);
  }
  if ([...remaining.values()].some(n => n !== 0)) return pending('The Doubles draw does not match paid entries.');

  const weighted = doublesSplit.map(x => gross*x);
  const amounts = weighted.map(x => Math.floor(x/100));
  const priority = [0,1,2].sort((a,b) => (weighted[b]%100) - (weighted[a]%100) || a-b);
  const remainder = gross - amounts.reduce((a,b) => a+b, 0);
  for (let i=0; i<remainder; i++) amounts[priority[i]]++;
  const [first, second, host] = amounts;
  const result = {reason:'',gross,first,second,host,awards:[]};
  const paidPlaces = doublesSplit[1] ? 2 : 1;
  if (draw.teams.length < paidPlaces) {
    return {...result, reason:'Not enough Doubles teams for the configured paid places.'};
  }
  if (draw.teams.some(t => !Number.isSafeInteger(t.total) || t.total < 0)) {
    return {...result, reason:'Enter Game 2 scores for all Doubles teams.'};
  }
  const ranked = [...draw.teams].sort((a,b) => b.total-a.total);
  // A payout tie rule has not been agreed. Don't publish an arbitrary order.
  if (ranked.slice(0, paidPlaces).some((t,i) => t.total === ranked[i+1]?.total)) {
    return {...result, reason:'Doubles teams tied at a paid place. Verify the tie payout before paying.'};
  }
  for (let i=0; i<paidPlaces; i++) {
    const names = [...ranked[i].names].sort((a,b) => key(a)<key(b) ? -1 : 1);
    const amount = amounts[i];
    names.forEach((name,j) => result.awards.push({name,amount:Math.floor(amount/2) + (!j ? amount%2 : 0)}));
  }
  return result;
}
