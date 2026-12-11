const codePattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const usd = new Intl.NumberFormat("en-US", {style:"currency", currency:"USD"});
export const formatPrize = cents => usd.format(cents / 100);
export const resultCode = text => codePattern.test(text.trim()) ? text.trim().toLowerCase() : null;

export function prizeCents(input) {
  const text = input.trim();
  if (text === "") return null;
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(text)) throw Error("Enter a prize amount in dollars, such as 25.50.");
  const [dollars, cents = ""] = text.split(".");
  return Number(dollars) * 100 + Number(cents.padEnd(2, "0"));
}

export function summarizeHistory(rows) {
  let games = 0, pins = 0, high = null, prizes = 0, resultsWithPrizes = 0;
  for (const row of rows) {
    for (const score of row.scratch_scores) {
      games++;
      pins += score;
      high = high === null ? score : Math.max(high, score);
    }
    if (Number.isInteger(row.prize_cents) && row.prize_cents >= 0) {
      prizes += row.prize_cents;
      resultsWithPrizes++;
    }
  }
  return {results: rows.length, games, average:games ? pins / games : null,
    high, recordedPrizes:resultsWithPrizes ? prizes : null};
}
