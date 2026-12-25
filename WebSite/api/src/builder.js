const WEIGHTS = {
  gaming: { gpu: .6, cpu: .25, ram: .1, storage: .05 },
  productivity: { cpu: .5, ram: .25, storage: .15, gpu: .1 },
  office: { cpu: .5, storage: .3, ram: .2, gpu: 0 },
};

function problems(p) {
  const { cpu, motherboard: mb, ram, gpu, psu, case: box } = p;
  const out = [];
  if (cpu && mb && cpu.specs.socket !== mb.specs.socket) out.push('CPU socket does not match motherboard');
  if (ram && mb && ram.specs.ramType !== mb.specs.ramType) out.push('RAM type does not match motherboard');
  if (box && mb && !box.specs.forms.includes(mb.specs.form)) out.push('Motherboard does not fit case');
  if (cpu && !gpu && !cpu.specs.igpu) out.push('No graphics: add a GPU');
  // 100 W for other parts, then 30% headroom
  const need = Math.ceil(((cpu?.specs.watts || 0) + (gpu?.specs.watts || 0) + 100) * 1.3);
  if (psu && psu.specs.wattage < need) out.push(`PSU too weak: needs ${need} W`);
  return out;
}

function suggest(products, budget, useCase, priority = 'performance') {
  const w = WEIGHTS[useCase];
  const of = c => products.filter(p => p.category === c).sort((a, b) => a.price - b.price);
  let best = null, bestRank = -Infinity;
  for (const cpu of of('cpu'))
  for (const motherboard of of('motherboard'))
  for (const ram of of('ram'))
  for (const storage of of('storage'))
  for (const gpu of [null, ...of('gpu')]) {
    const parts = { cpu, motherboard, ram, storage, gpu };
    if (problems(parts).length) continue;
    parts.case = of('case').find(c => !problems({ ...parts, case: c }).length);
    parts.psu = of('psu').find(psu => !problems({ ...parts, psu }).length);
    if (!parts.case || !parts.psu) continue;
    const total = Object.values(parts).reduce((s, p) => s + (p?.price || 0), 0);
    const score = Object.entries(w).reduce((s, [k, v]) => s + v * (parts[k]?.specs.score || 0), 0);
    if (total > budget) continue;
    const rank = priority === 'value' ? score / total : score;
    if (rank > bestRank || (rank === bestRank && (score > best.score || (score === best.score && total < best.total)))) {
      best = { parts, total, score, priority, valueRatio: score / (total / 1000) };
      bestRank = rank;
    }
  }
  return best;
}
module.exports = { suggest, problems, WEIGHTS };
