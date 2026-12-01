// A sorsolás tiszta logikája (DOM nélkül), hogy külön tesztelhető legyen.

export function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

// A nyertes város: csak olyan, ahol van kép; ha több ilyen van, nem ugyanaz, mint legutóbb.
export function pickWinner(eligible, lastId, rnd = Math.random) {
  if (!eligible.length) return null;
  const pool = eligible.length > 1 ? eligible.filter((c) => c.id !== lastId) : eligible;
  return pool[Math.floor(rnd() * pool.length)];
}

// A nyertes város képe: ha több van, nem ugyanaz, mint legutóbb.
export function pickPhoto(photos, lastId, rnd = Math.random) {
  if (!photos.length) return null;
  const pool = photos.length > 1 ? photos.filter((p) => p.id !== lastId) : photos;
  return pool[Math.floor(rnd() * pool.length)];
}

// Idézet: ha több van, nem ugyanaz, mint legutóbb.
export function pickQuote(quotes, lastId, rnd = Math.random) {
  if (!quotes.length) return null;
  const pool = quotes.length > 1 ? quotes.filter((q) => q.id !== lastId) : quotes;
  return pool[Math.floor(rnd() * pool.length)];
}

// Az ugrálás sorrendje: az összes város között kószál, az utolsó pár ugrás a nyertes közelébe
// szűkül (mint egy lassuló rulett), az utolsó ugrás mindig a nyertesen ér véget.
export function buildSequence(cities, winner, pos, steps, rnd = Math.random) {
  const others = cities.filter((c) => c.id !== winner.id);
  if (!others.length) return [winner];
  const wp = pos.get(winner.id);
  const near = others
    .slice()
    .sort((a, b) => dist(pos.get(a.id), wp) - dist(pos.get(b.id), wp))
    .slice(0, Math.min(8, others.length));
  const seq = [];
  let prev = null;
  for (let i = 0; i < steps - 1; i++) {
    const base = i >= steps - 5 ? near : others;
    const pool = base.filter((c) => !prev || c.id !== prev.id);
    const usable = pool.length ? pool : base;
    prev = usable[Math.floor(rnd() * usable.length)];
    seq.push(prev);
  }
  seq.push(winner);
  return seq;
}

// Az egyes ugrások közötti várakozás (ms): gyorsan indul, fokozatosan lassul.
export function hopDelays(steps, fast = 55, slow = 525, power = 2.4) {
  return Array.from({ length: steps }, (_, i) =>
    fast + (slow - fast) * Math.pow(steps > 1 ? i / (steps - 1) : 1, power));
}
