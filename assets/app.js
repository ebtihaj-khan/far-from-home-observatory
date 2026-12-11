(function () {
'use strict';
const DAY = 864e5;
const BANDS = ['0 km (at home)', '0–10 km', '10–100 km', '100+ km'];
const SHORT = ['0 km', '0–10 km', '10–100 km', '100+ km'];
const $ = (id) => document.getElementById(id);
const pct1 = d3.format('.1%'), pct2 = d3.format('.2%'), pp = d3.format('+.1f');
const utc = d3.utcParse('%Y-%m-%d'), fmtD = d3.utcFormat('%d %b'), fmtDY = d3.utcFormat('%d %b %Y');

let meta, names, scale = 10000, ver = '';
const countries = {};            // iso -> series
const nAreas = {};               // iso -> number of areas
const MIN_AREAS = 20;            // fewer areas than this is too noisy to rank
const areaCache = {};            // iso -> Promise<Map id -> {id,name,level,series}>
const MAX_PLACES = 4;
const PCOL = ['var(--p0)', 'var(--p1)', 'var(--p2)', 'var(--p3)'];
const ORD = ['First place', 'Second place', 'Third place', 'Fourth place'];
const places = [{ iso: 'USA', area: '' }, { iso: 'GBR', area: '' }];
let worldSeries = null, worldAreas = 0, ranked = [], band = 0, smooth = true, stats = [], sortKey = 'home', sortDir = -1, token = 0;
let pickerParts = [];

function fetchJSON(path) {
  return fetch(path + '?v=' + encodeURIComponent(ver)).then((r) => {
    if (!r.ok) throw new Error(path + ' ' + r.status);
    return r.json();
  });
}
function mkSeries(dates, flat) {
  const y = [];
  for (let i = 0; i < dates.length; i++) {
    y.push([0, 1, 2, 3].map((b) => (flat[i * 4 + b] == null ? NaN : flat[i * 4 + b] / scale)));
  }
  return { d: dates, x: dates.map((s) => +utc(s)), y };
}
function loadAreas(iso) {
  if (areaCache[iso]) return areaCache[iso];
  areaCache[iso] = Promise.all(meta.months.map((m) =>
    fetch('data/areas/' + m + '/' + iso + '.json?v=' + encodeURIComponent(ver)).then((r) => (r.ok ? r.json() : null)).catch(() => null)
  )).then((files) => {
    const out = new Map();
    for (const f of files) {
      if (!f) continue;
      for (const [id, name, level, flat] of f.areas) {
        let a = out.get(id);
        if (!a) { a = { id, name, level, d: [], flat: [] }; out.set(id, a); }
        a.d.push(...f.dates);
        for (const v of flat) a.flat.push(v);
      }
    }
    for (const a of out.values()) { a.series = mkSeries(a.d, a.flat); delete a.flat; }
    return out;
  });
  return areaCache[iso];
}
function getSeries(p) {
  if (!p.area) return Promise.resolve(countries[p.iso]);
  return loadAreas(p.iso).then((m) => (m.get(p.area) ? m.get(p.area).series : countries[p.iso]));
}
function placeName(p, areas) {
  let n = names[p.iso] || p.iso;
  if (p.area && areas && areas.get(p.area)) n += ' · ' + areas.get(p.area).name;
  return n;
}
function meanWin(s, b, end, days) {
  let t = 0, c = 0;
  for (let i = 0; i < s.x.length; i++) {
    if (s.x[i] > end - days * DAY && s.x[i] <= end && !isNaN(s.y[i][b])) { t += s.y[i][b]; c++; }
  }
  return c ? t / c : NaN;
}
function fmtVal(v, b) { return isNaN(v) ? '—' : (b >= 2 ? pct2(v) : pct1(v)); }
function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
function txt(tag, text, cls) { const e = document.createElement(tag); e.textContent = text; if (cls) e.className = cls; return e; }

/* ---------- statistics for all countries ---------- */
function computeStats() {
  const end = +utc(meta.last_date);
  stats = Object.keys(countries).map((iso) => {
    const s = countries[iso];
    const now = [0, 1, 2, 3].map((b) => meanWin(s, b, end, 7));
    const prev = meanWin(s, 0, end - 7 * DAY, 7);
    return { iso, name: names[iso] || iso, now, chg: (now[0] - prev) * 100, n: nAreas[iso] };
  }).filter((r) => !isNaN(r.now[0]));
  ranked = stats.filter((r) => r.n >= MIN_AREAS);
  const acc = new Map();
  ranked.forEach((r) => {
    const sr = countries[r.iso];
    sr.x.forEach((t, i) => {
      let a = acc.get(t);
      if (!a) { a = { t: [0, 0, 0, 0], c: [0, 0, 0, 0] }; acc.set(t, a); }
      for (let b = 0; b < 4; b++) if (!isNaN(sr.y[i][b])) { a.t[b] += sr.y[i][b]; a.c[b]++; }
    });
  });
  const xs = [...acc.keys()].sort((p, q) => p - q);
  worldSeries = { d: xs.map((t) => new Date(t).toISOString().slice(0, 10)), x: xs, y: xs.map((t) => acc.get(t).t.map((v, b) => (acc.get(t).c[b] ? v / acc.get(t).c[b] : NaN))) };
  worldAreas = stats.reduce((n, r) => n + (r.n || 0), 0);
}

/* ---------- pickers ---------- */
function buildPickers() {
  const root = $('pickers');
  clear(root);
  pickerParts = [];
  places.forEach((pl, key) => {
    const box = document.createElement('div');
    box.className = 'picker';
    box.style.borderColor = PCOL[key];
    const head = document.createElement('div'); head.className = 'phead';
    head.append(txt('span', ORD[key], 'tag'));
    if (places.length > 2) {
      const rm = txt('button', 'Remove', 'btn small'); rm.type = 'button';
      rm.setAttribute('aria-label', 'Remove ' + ORD[key].toLowerCase());
      rm.onclick = () => { places.splice(key, 1); buildPickers(); places.forEach((_, k) => fillAreas(k)); update(); };
      head.append(rm);
    }
    const cs = document.createElement('select'); cs.className = 'sel'; cs.setAttribute('aria-label', 'Country, ' + ORD[key].toLowerCase());
    Object.keys(names).filter((i) => countries[i]).sort((a, b) => names[a].localeCompare(names[b]))
      .forEach((i) => cs.append(new Option(names[i], i)));
    const q = document.createElement('input'); q.type = 'search'; q.className = 'sel'; q.placeholder = 'Search districts'; q.setAttribute('aria-label', 'Search districts, ' + ORD[key].toLowerCase());
    const as = document.createElement('select'); as.className = 'sel'; as.setAttribute('aria-label', 'District, ' + ORD[key].toLowerCase());
    box.append(head, cs, q, as);
    root.append(box);
    pickerParts[key] = { cs, q, as };
    cs.onchange = () => { places[key] = { iso: cs.value, area: '' }; q.value = ''; fillAreas(key); update(); };
    q.oninput = () => fillAreas(key);
    as.onchange = () => { places[key].area = as.value; update(); };
  });
  $('addPlace').hidden = places.length >= MAX_PLACES;
}
function fillAreas(key) {
  const { cs, q, as } = pickerParts[key];
  const p = places[key];
  cs.value = p.iso;
  clear(as);
  as.append(new Option('Whole country (average of districts)', ''));
  as.disabled = true;
  loadAreas(p.iso).then((m) => {
    if (!places[key] || places[key] !== p) return;
    const list = [...m.values()];
    const cnt = {}; list.forEach((a) => { cnt[a.name] = (cnt[a.name] || 0) + 1; });
    const hasL2 = list.some((a) => a.level === 2);
    const f = q.value.trim().toLowerCase();
    clear(as);
    as.append(new Option('Whole country (average of districts)', ''));
    list.sort((a, b) => a.name.localeCompare(b.name)).forEach((a) => {
      let label = a.name;
      if (hasL2 && a.level < 2) label += ' (region)';
      if (cnt[a.name] > 1) label += ' · ' + a.id;
      if (f && !label.toLowerCase().includes(f) && a.id !== p.area) return;
      as.append(new Option(label, a.id));
    });
    as.value = p.area;
    as.disabled = false;
  });
}

/* ---------- charts ---------- */
function axes(svg, x, y, W, H, m, fmtY) {
  svg.append('g').selectAll('line').data(y.ticks(5)).join('line')
    .attr('x1', m.l).attr('x2', W - m.r).attr('y1', (d) => y(d)).attr('y2', (d) => y(d)).style('stroke', 'var(--grid)');
  svg.append('g').selectAll('text').data(y.ticks(5)).join('text')
    .attr('x', m.l - 6).attr('y', (d) => y(d) + 4).attr('text-anchor', 'end').text(fmtY);
  const ticks = x.ticks(Math.max(2, Math.floor((W - m.l - m.r) / 80)));
  svg.append('g').selectAll('text').data(ticks).join('text')
    .attr('x', (d) => Math.min(x(d), W - 16)).attr('y', H - 8).attr('text-anchor', (d) => (x(d) > W - 30 ? 'end' : 'middle')).text(fmtD);
}
function tooltipFor(el) {
  let tip = el.querySelector('.tip');
  if (!tip) { tip = document.createElement('div'); tip.className = 'tip'; tip.hidden = true; el.append(tip); }
  return tip;
}
function place_tip(tip, el, px) {
  tip.hidden = false;
  tip.style.top = '0px';
  tip.style.left = Math.max(0, Math.min(px + 10, el.clientWidth - tip.offsetWidth)) + 'px';
}
function smoothPoints(s, b) {
  const pts = [];
  for (let i = 0; i < s.x.length; i++) {
    if (isNaN(s.y[i][b])) continue;
    if (!smooth) { pts.push({ x: s.x[i], y: s.y[i][b], raw: s.y[i][b] }); continue; }
    let t = 0, c = 0;
    for (let j = 0; j <= i; j++) {
      if (s.x[j] > s.x[i] - 7 * DAY && !isNaN(s.y[j][b])) { t += s.y[j][b]; c++; }
    }
    pts.push({ x: s.x[i], y: t / c, raw: s.y[i][b] });
  }
  return pts;
}
function drawCompare(series, labels) {
  const el = $('cmpChart'); clear(el);
  const lines = series.map((s, i) => ({ pts: smoothPoints(s, band), col: PCOL[i], name: labels[i] }));
  const all = lines.flatMap((l) => l.pts);
  if (!all.length) { el.append(txt('p', 'No data for this selection.', 'loading')); return; }
  const W = Math.max(el.clientWidth, 280), H = 300, m = { t: 10, r: 12, b: 28, l: 52 };
  const xs = d3.extent(all, (p) => p.x), ys = d3.extent(all, (p) => p.y);
  const pad = (ys[1] - ys[0]) * 0.12 || 0.005;
  const x = d3.scaleUtc().domain(xs).range([m.l, W - m.r]);
  const y = d3.scaleLinear().domain([ys[0] - pad, ys[1] + pad]).nice().range([H - m.b, m.t]);
  const fy = ys[1] < 0.05 ? pct2 : pct1;
  const svg = d3.create('svg').attr('viewBox', '0 0 ' + W + ' ' + H).attr('role', 'img')
    .attr('aria-label', 'Line chart of ' + SHORT[band] + ' share over time for ' + labels.join(', '));
  axes(svg, x, y, W, H, m, fy);
  for (const l of lines) {
    let run = [], prev = null;
    const flush = () => { if (run.length > 1) svg.append('path').attr('d', d3.line().x((p) => x(p.x)).y((p) => y(p.y))(run)).style('fill', 'none').style('stroke', l.col).style('stroke-width', 2); run = []; };
    for (const p of l.pts) {
      if (prev && p.x - prev.x > 3 * DAY) {
        flush();
        svg.append('line').attr('x1', x(prev.x)).attr('y1', y(prev.y)).attr('x2', x(p.x)).attr('y2', y(p.y))
          .style('stroke', l.col).style('stroke-width', 1.5).style('stroke-dasharray', '3 4').style('opacity', 0.6);
      }
      run.push(p); prev = p;
    }
    flush();
    if (l.pts.length === 1) svg.append('circle').attr('cx', x(l.pts[0].x)).attr('cy', y(l.pts[0].y)).attr('r', 3).style('fill', l.col);
  }
  const tip = tooltipFor(el);
  const bis = d3.bisector((p) => p.x).center;
  svg.append('rect').attr('x', m.l).attr('y', m.t).attr('width', W - m.l - m.r).attr('height', H - m.t - m.b).style('fill', 'transparent')
    .on('mousemove', (ev) => {
      const px = d3.pointer(ev)[0], t = +x.invert(px);
      const parts = lines.map((l) => { const p = l.pts[bis(l.pts, t)]; return p ? l.name + ' ' + fmtVal(smooth ? p.y : p.raw, band) : null; }).filter(Boolean);
      tip.textContent = fmtDY(new Date(t)) + ' · ' + parts.join(' · ');
      place_tip(tip, el, px);
    }).on('mouseleave', () => { tip.hidden = true; });
  el.prepend(svg.node());
}
function drawStack(s, el, label) {
  clear(el);
  if (!s || !s.x.length) { el.append(txt('p', 'No data.', 'loading')); return; }
  const W = Math.max(el.clientWidth, 280), H = 210, m = { t: 8, r: 10, b: 28, l: 44 };
  const x0 = s.x[0] - DAY / 2, x1 = s.x[s.x.length - 1] + DAY / 2;
  const x = d3.scaleUtc().domain([x0, x1]).range([m.l, W - m.r]);
  const y = d3.scaleLinear().domain([0, 1]).range([H - m.b, m.t]);
  const nDays = (x1 - x0) / DAY, bw = Math.max(1, (W - m.l - m.r) / nDays * 0.9);
  const svg = d3.create('svg').attr('viewBox', '0 0 ' + W + ' ' + H).attr('role', 'img').attr('aria-label', 'Stacked bars of the share by distance band over time, ' + label);
  axes(svg, x, y, W, H, m, d3.format('.0%'));
  s.x.forEach((t, i) => {
    let c = 0;
    for (let b = 0; b < 4; b++) {
      const v = isNaN(s.y[i][b]) ? 0 : Math.max(0, s.y[i][b]);
      const top = Math.min(1, c + v);
      svg.append('rect').attr('x', x(t) - bw / 2).attr('width', bw).attr('y', y(top)).attr('height', Math.max(0, y(c) - y(top))).style('fill', 'var(--c' + b + ')');
      c = top;
    }
  });
  const tip = tooltipFor(el), bis = d3.bisector((v) => v).center;
  svg.append('rect').attr('x', m.l).attr('y', m.t).attr('width', W - m.l - m.r).attr('height', H - m.t - m.b).style('fill', 'transparent')
    .on('mousemove', (ev) => {
      const px = d3.pointer(ev)[0], i = bis(s.x, +x.invert(px));
      tip.textContent = fmtDY(new Date(s.x[i])) + ' · ' + SHORT.map((n, b) => n + ' ' + fmtVal(s.y[i][b], b)).join(' · ');
      place_tip(tip, el, px);
    }).on('mouseleave', () => { tip.hidden = true; });
  el.prepend(svg.node());
}
function hbar(el, rows, fmt, colorFn, diverge) {
  clear(el);
  if (!rows.length) return;
  const W = Math.max(el.clientWidth, 280), rh = 19, H = rows.length * rh + 10, mgL = 132, mgR = 52;
  const vs = rows.filter((r) => !r.gap).map((r) => r.v), ext = d3.extent(vs);
  const x = d3.scaleLinear().domain(diverge ? [Math.min(0, ext[0]), Math.max(0, ext[1])] : [Math.min(0, ext[0]), ext[1]]).nice().range([mgL, W - mgR]);
  const svg = d3.create('svg').attr('viewBox', '0 0 ' + W + ' ' + H).attr('role', 'img').attr('aria-label', 'Bar chart by country');
  rows.forEach((r, i) => {
    const g = svg.append('g').attr('transform', 'translate(0,' + (i * rh + 4) + ')');
    if (r.gap) { g.append('text').attr('x', mgL - 6).attr('y', 12).attr('text-anchor', 'end').text('…'); return; }
    g.style('cursor', 'pointer');
    const x0 = x(0), x1 = x(r.v);
    g.append('text').attr('x', mgL - 6).attr('y', 12).attr('text-anchor', 'end').text(r.label.length > 20 ? r.label.slice(0, 19) + '…' : r.label);
    g.append('rect').attr('x', Math.min(x0, x1)).attr('y', 2).attr('width', Math.max(1, Math.abs(x1 - x0))).attr('height', rh - 6).attr('rx', 2).style('fill', colorFn(r));
    g.append('text').attr('x', r.v >= 0 ? x1 + 4 : x0 + 4).attr('y', 12).attr('text-anchor', r.v >= 0 ? 'start' : 'start').text(fmt(r.v));
    g.append('title').text(r.label + ': ' + fmt(r.v));
    g.on('click', () => setPlace(r.iso));
  });
  el.append(svg.node());
}
function drawRankShift() {
  const byHome = ranked.slice().sort((a, b) => b.now[0] - a.now[0]);
  const rows = byHome.slice(0, 12).map((r) => ({ label: r.name, iso: r.iso, v: r.now[0] }))
    .concat([{ gap: true }], byHome.slice(-12).map((r) => ({ label: r.name, iso: r.iso, v: r.now[0] })));
  hbar($('rankChart'), rows, pct1, (r) => (places.some((p) => p.iso === r.iso) ? PCOL[places.findIndex((p) => p.iso === r.iso)] : 'var(--muted)'), false);
  const byChg = ranked.filter((r) => !isNaN(r.chg)).sort((a, b) => b.chg - a.chg);
  const sh = byChg.slice(0, 10).map((r) => ({ label: r.name, iso: r.iso, v: r.chg }))
    .concat([{ gap: true }], byChg.slice(-10).map((r) => ({ label: r.name, iso: r.iso, v: r.chg })));
  hbar($('shiftChart'), sh, (v) => pp(v), (r) => (places.some((p) => p.iso === r.iso) ? PCOL[places.findIndex((p) => p.iso === r.iso)] : 'var(--muted)'), true);
}

/* ---------- tables and text ---------- */
function drawCompareTable(series, labels) {
  const end = +utc(meta.last_date), t = $('cmpTable'); clear(t);
  const th = document.createElement('thead'), tr = document.createElement('tr');
  tr.append(txt('th', 'Latest 7 days'));
  labels.forEach((l, i) => { const h = txt('th', l); h.style.color = PCOL[i]; tr.append(h); });
  th.append(tr); t.append(th);
  const tb = document.createElement('tbody');
  for (let b = 0; b < 4; b++) {
    const vals = series.map((s) => meanWin(s, b, end, 7)), r = document.createElement('tr');
    r.append(txt('td', SHORT[b]));
    vals.forEach((v, i) => {
      const td = txt('td', fmtVal(v, b));
      if (i > 0 && !isNaN(v - vals[0])) td.append(txt('span', '  ' + pp((v - vals[0]) * 100), 'muted small'));
      r.append(td);
    });
    tb.append(r);
  }
  t.append(tb);
}
function drawKpis() {
  const el = $('kpis'); clear(el);
  const s = worldSeries, end = +utc(meta.last_date), label = 'world average';
  [[0, true], [2, false], [3, false]].forEach(([b, goodUp]) => {
    const now = meanWin(s, b, end, 7), prev = meanWin(s, b, end - 7 * DAY, 7), c = (now - prev) * 100;
    const d = document.createElement('div'); d.className = 'kpi';
    d.append(txt('div', SHORT[b] + ' share, ' + label + ', latest 7 days', 'lab'), txt('div', fmtVal(now, b), 'val'));
    const cls = isNaN(c) ? 'flat' : Math.abs(c) < 0.1 ? 'flat' : ((c > 0) === goodUp ? 'good' : 'bad');
    d.append(txt('div', isNaN(c) ? '—' : pp(c) + ' pts vs the 7 days before', 'chg ' + cls));
    el.append(d);
  });
  const d = document.createElement('div'); d.className = 'kpi';
  d.append(txt('div', 'Coverage', 'lab'), txt('div', String(stats.length), 'val'),
    txt('div', 'countries, ' + worldAreas.toLocaleString('en-US') + ' areas. The world average uses the ' + ranked.length + ' with ' + MIN_AREAS + '+ areas.', 'chg flat'));
  el.append(d);
}
function drawStacks(series, labels) {
  const grid = $('stackGrid'); clear(grid);
  const items = [{ s: worldSeries, l: 'World average', c: 'var(--muted)' }].concat(series.map((s, i) => ({ s, l: labels[i], c: PCOL[i] })));
  const charts = items.map((it) => {
    const card = document.createElement('div'); card.className = 'mini';
    const h = txt('h3', it.l); h.style.borderLeft = '4px solid ' + it.c; h.style.paddingLeft = '8px';
    const ch = document.createElement('div'); ch.className = 'chart';
    card.append(h, ch); grid.append(card);
    return ch;
  });
  items.forEach((it, i) => drawStack(it.s, charts[i], it.l));
}
function drawTable() {
  const t = $('allTable'); clear(t);
  const cols = [['name', 'Country'], ['n', 'Areas'], ['home', '0 km'], ['short', '0–10 km'], ['mid', '10–100 km'], ['far', '100+ km'], ['chg', 'Home, change (pts)']];
  const val = (r, k) => ({ name: r.name, n: r.n, home: r.now[0], short: r.now[1], mid: r.now[2], far: r.now[3], chg: r.chg })[k];
  const th = document.createElement('thead'), tr = document.createElement('tr');
  cols.forEach(([k, h]) => { const c = txt('th', h + (sortKey === k ? (sortDir > 0 ? ' ▲' : ' ▼') : '')); c.onclick = () => { if (sortKey === k) sortDir = -sortDir; else { sortKey = k; sortDir = k === 'name' ? 1 : -1; } drawTable(); }; tr.append(c); });
  th.append(tr); t.append(th);
  const f = $('search').value.trim().toLowerCase();
  const hide = $('hideSmall').checked;
  const rows = stats.filter((r) => (!hide || r.n >= MIN_AREAS) && (!f || r.name.toLowerCase().includes(f) || r.iso.toLowerCase() === f))
    .sort((a, b) => { const x = val(a, sortKey), y = val(b, sortKey); return (typeof x === 'string' ? x.localeCompare(y) : (isNaN(x) ? -1e9 : x) - (isNaN(y) ? -1e9 : y)) * sortDir; });
  const tb = document.createElement('tbody');
  rows.forEach((r) => {
    const row = document.createElement('tr');
    [r.name, String(r.n), pct1(r.now[0]), pct1(r.now[1]), pct2(r.now[2]), pct2(r.now[3]), isNaN(r.chg) ? '—' : pp(r.chg)].forEach((v) => row.append(txt('td', v)));
    row.onclick = () => setPlace(r.iso);
    tb.append(row);
  });
  t.append(tb);
}
function legends(labels) {
  const c = $('cmpLegend'); clear(c);
  labels.map((n, i) => [PCOL[i], n]).forEach(([col, n]) => { const s = document.createElement('span'); const i = document.createElement('i'); i.style.background = col; s.append(i, n); c.append(s); });
  const l = $('stackLegend'); clear(l);
  BANDS.forEach((n, b) => { const s = document.createElement('span'); const i = document.createElement('i'); i.style.background = 'var(--c' + b + ')'; s.append(i, n); l.append(s); });
}

/* ---------- orchestration ---------- */
function setPlace(iso) {
  places[0] = { iso, area: '' };
  pickerParts[0].q.value = '';
  fillAreas(0);
  update();
  $('compare').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function saveHash() {
  const p = new URLSearchParams({ p: places.map((x) => x.iso + (x.area ? ':' + x.area : '')).join(','), band: band });
  history.replaceState(null, '', '#' + p.toString());
}
async function update() {
  const my = ++token;
  saveHash();
  const [series, maps] = await Promise.all([Promise.all(places.map(getSeries)), Promise.all(places.map((p) => loadAreas(p.iso)))]);
  if (my !== token) return;
  const labels = places.map((p, i) => placeName(p, maps[i]));
  legends(labels);
  drawCompare(series, labels);
  drawCompareTable(series, labels);
  drawKpis();
  drawStacks(series, labels);
  drawRankShift();
  const end = +utc(meta.last_date), base = meanWin(series[0], band, end, 7), sentences = [];
  for (let i = 1; i < places.length; i++) {
    const d = meanWin(series[i], band, end, 7) - base;
    if (!isNaN(d)) sentences.push(labels[i] + ' is ' + Math.abs(d * 100).toFixed(1) + ' points ' + (d >= 0 ? 'above' : 'below') + ' ' + labels[0]);
  }
  $('cmpNote').textContent = sentences.length ? 'In the latest 7 days, for the ' + SHORT[band] + ' share: ' + sentences.join('; ') + '.' : '';
}
function lede() {
  const hi = ranked.slice().sort((a, b) => b.now[0] - a.now[0]);
  const avg = d3.mean(ranked, (r) => r.now[0]);
  $('lede').textContent = 'Across ' + ranked.length + ' countries with at least ' + MIN_AREAS + ' areas, ' + pct1(avg) + ' of pings came from people at home in the latest 7 days (simple average). Highest: ' + hi[0].name + ' ' + pct1(hi[0].now[0]) + '. Lowest: ' + hi[hi.length - 1].name + ' ' + pct1(hi[hi.length - 1].now[0]) + '.';
  $('through').textContent = 'Data from ' + fmtDY(utc(meta.first_date)) + ' to ' + fmtDY(utc(meta.last_date)) + ' (' + meta.n_dates + ' days). Last checked ' + meta.checked_at.slice(0, 10) + '.';
}
function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  const ok = (i) => i && names[i] && countries[i];
  let list = [];
  if (p.get('p')) {
    list = p.get('p').split(',').map((t) => { const [iso, area] = t.split(':'); return { iso, area: area || '' }; }).filter((x) => ok(x.iso));
  } else if (ok(p.get('a')) || ok(p.get('b'))) {
    if (ok(p.get('a'))) list.push({ iso: p.get('a'), area: p.get('aa') || '' });
    if (ok(p.get('b'))) list.push({ iso: p.get('b'), area: p.get('ba') || '' });
  }
  if (list.length === 1) list.push(list[0].iso === 'GBR' ? { iso: 'USA', area: '' } : { iso: 'GBR', area: '' });
  if (list.length) places.splice(0, places.length, ...list.slice(0, MAX_PLACES));
  if (['0', '1', '2', '3'].includes(p.get('band'))) band = +p.get('band');
}

async function init() {
  try {
    meta = await fetch('data/meta.json').then((r) => r.json());
    ver = meta.checked_at; scale = meta.scale || 10000;
    const [nm, cs] = await Promise.all([fetchJSON('data/country_names.json'), fetchJSON('data/countries.json')]);
    names = nm;
    for (const iso of Object.keys(cs)) { countries[iso] = mkSeries(cs[iso].dates, cs[iso].v); nAreas[iso] = cs[iso].n || 0; }
  } catch (e) {
    $('lede').textContent = 'The data could not be loaded. ' + e.message;
    $('lede').className = 'lede fail';
    return;
  }
  try {
    readHash();
    computeStats();
    lede();
    buildPickers();
    $('addPlace').onclick = () => {
      if (places.length >= MAX_PLACES) return;
      const used = new Set(places.map((x) => x.iso));
      const next = ['DEU', 'FRA', 'JPN', 'BRA', 'IND', 'NGA'].find((i) => !used.has(i) && countries[i]) || Object.keys(countries).find((i) => !used.has(i));
      places.push({ iso: next, area: '' });
      buildPickers(); places.forEach((_, k) => fillAreas(k)); update();
    };
    $('band').value = String(band); $('smooth').checked = smooth;
    $('band').onchange = (e) => { band = +e.target.value; update(); };
    $('smooth').onchange = (e) => { smooth = e.target.checked; update(); };
    $('search').oninput = drawTable; $('hideSmall').onchange = drawTable;
    drawTable();
    places.forEach((_, k) => fillAreas(k));
    update();
    window.addEventListener('hashchange', () => { readHash(); $('band').value = String(band); buildPickers(); places.forEach((_, k) => fillAreas(k)); update(); });
    let raf = 0;
    window.addEventListener('resize', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(update); });

  } catch (e) {
    $('lede').textContent = 'Something went wrong while drawing the page: ' + e.message + '. Try a hard refresh.';
    $('lede').className = 'lede fail';
    console.error(e);
  }
}
init();
})();
