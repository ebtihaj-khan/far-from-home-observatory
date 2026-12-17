(function () {
'use strict';
const DAY = 864e5;
const SHORT = ['0 km', '0–10 km', '10–100 km', '100+ km', '10 km or more'];
const BASE = ['2026-09-08', '2026-10-05'];  // 4 full weeks. Each weekday appears 4 times.
const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const wdIdx = (t) => (new Date(t).getUTCDay() + 6) % 7;
const $ = (id) => document.getElementById(id);
const pct1 = d3.format('.1%'), pct2 = d3.format('.2%'), pp = d3.format('+.1f');
const utc = d3.utcParse('%Y-%m-%d'), fmtD = d3.utcFormat('%d %b'), fmtDY = d3.utcFormat('%d %b %Y'), fmtDW = d3.utcFormat('%A %d %b %Y');
const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const MAX_PLACES = 8, MIN_AREAS = 20;
const PCOL = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => 'var(--p' + i + ')');
const SYM = [d3.symbolCircle, d3.symbolSquare, d3.symbolDiamond, d3.symbolTriangle, d3.symbolCross, d3.symbolStar, d3.symbolWye, d3.symbolSquare2 || d3.symbolDiamond2];
const symPath = (i, size) => d3.symbol().type(SYM[i % SYM.length]).size(size)();
const SUGGEST = ['DEU', 'FRA', 'JPN', 'BRA', 'IND', 'NGA', 'AUS', 'MEX'];

let meta, names, scale = 10000, ver = '', checkedAt = '';
const countryMonths = {};
const countries = {}, nAreas = {}, areaCache = {};
const places = [{ iso: 'USA', area: '' }, { iso: 'GBR', area: '' }];
let state = { series: null, labels: null, maps: null };
let editing = -1, editor = null;
let hotData = null, hotIso = null, qualData = null;
let evOwn = {}, evShared = new Map(), evMeta = null, evOn = true;
let anoms = [], syncDays = [], worldSeries = null, worldAreas = 0, ranked = [], stats = [];
let band = 0, view = 'level', smooth = true, sortKey = 'home', sortDir = -1, token = 0, drewOnce = false;

/* ---------- data ---------- */
function fetchJSON(path) {
  return fetch(path + '?v=' + encodeURIComponent(ver)).then((r) => {
    if (!r.ok) throw new Error(path + ' ' + r.status);
    return r.json();
  });
}
function mkSeries(dates, flat) {
  const y = [];
  for (let i = 0; i < dates.length; i++) {
    const r = [0, 1, 2, 3].map((b) => (flat[i * 4 + b] == null ? NaN : flat[i * 4 + b] / scale));
    r.push(r[2] + r[3]);
    y.push(r);
  }
  return { d: dates, x: dates.map((s) => +utc(s)), y };
}
function loadAreas(iso) {
  if (areaCache[iso]) return areaCache[iso];
  areaCache[iso] = Promise.all((countryMonths[iso] || meta.months).map((m) =>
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
  const c = names[p.iso] || p.iso;
  if (p.area && areas && areas.get(p.area)) return areas.get(p.area).name + ', ' + c;
  return c;
}
function meanWin(s, b, end, days) {
  let t = 0, c = 0;
  for (let i = 0; i < s.x.length; i++) if (s.x[i] > end - days * DAY && s.x[i] <= end && !isNaN(s.y[i][b])) { t += s.y[i][b]; c++; }
  return c ? t / c : NaN;
}
const fmtVal = (v, b) => (isNaN(v) ? '—' : (b >= 2 ? pct2(v) : pct1(v)));
const fmtDev = d3.format('+.2f');
/* The usual level of a place: its mean for each weekday inside the reference window. */
function usual(s, b) {
  const t0 = +utc(BASE[0]), t1 = +utc(BASE[1]), sum = new Array(7).fill(0), cnt = new Array(7).fill(0);
  for (let i = 0; i < s.x.length; i++) {
    if (s.x[i] >= t0 && s.x[i] <= t1 && !isNaN(s.y[i][b])) { const w = wdIdx(s.x[i]); sum[w] += s.y[i][b]; cnt[w]++; }
  }
  return cnt.some((c) => c < 3) ? null : sum.map((t, w) => t / cnt[w]);
}
/* Mean difference from the usual level over a window, in percentage points. */
function devWin(s, b, end, days) {
  const u = usual(s, b);
  if (!u) return NaN;
  let t = 0, c = 0;
  for (let i = 0; i < s.x.length; i++) if (s.x[i] > end - days * DAY && s.x[i] <= end && !isNaN(s.y[i][b])) { t += s.y[i][b] - u[wdIdx(s.x[i])]; c++; }
  return c ? (t / c) * 100 : NaN;
}
function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
function txt(tag, text, cls) { const e = document.createElement(tag); e.textContent = text; if (cls) e.className = cls; return e; }
function div(cls) { const e = document.createElement('div'); if (cls) e.className = cls; return e; }
const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/* ---------- data quality ---------- */
const QUAL = ['Low', 'Medium', 'High'];
/* Rates the series on screen. Noise = the typical jump of the daily value around the usual level for
   its weekday, relative to the size of the value. Negative values and missing days lower the rating. */
function quality(s, b) {
  const end = +utc(meta.last_date), from = end - 89 * DAY, idx = [];
  for (let i = 0; i < s.x.length; i++) if (s.x[i] >= from && s.x[i] <= end && !isNaN(s.y[i][b])) idx.push(i);
  if (idx.length < 28) return null;
  const by = Array.from({ length: 7 }, () => []);
  idx.forEach((i) => by[wdIdx(s.x[i])].push(s.y[i][b]));
  if (by.some((a) => a.length < 3)) return null;
  const med = by.map((a) => d3.median(a)), res = idx.map((i) => s.y[i][b] - med[wdIdx(s.x[i])]);
  const sigma = 1.4826 * d3.median(res.map(Math.abs)), level = Math.abs(d3.median(idx.map((i) => s.y[i][b])));
  const rel = sigma / Math.max(level, 0.005);
  const neg = idx.filter((i) => s.y[i][b] < 0).length / idx.length;
  const missing = Math.max(0, Math.round((s.x[idx[idx.length - 1]] - s.x[idx[0]]) / DAY) + 1 - idx.length);
  let lvl = rel <= 0.03 ? 2 : rel <= 0.1 ? 1 : 0;
  if (neg >= 0.05) lvl = 0;
  if (missing >= 7) lvl = Math.max(0, lvl - 1);
  return { lvl, rel, sigma: sigma * 100, neg, missing };
}
function qualText(q, b, place) {
  if (!q) return 'Data quality: not enough data to rate the ' + SHORT[b] + ' share.';
  const lines = ['Data quality: ' + QUAL[q.lvl] + ' for the ' + SHORT[b] + ' share.',
    'Daily values vary by about ±' + q.sigma.toFixed(2) + ' points around the usual level for the weekday. That is ' + (q.rel * 100).toFixed(1) + '% of the value.'];
  if (q.neg > 0) lines.push((q.neg * 100).toFixed(0) + '% of days have a negative value.');
  if (q.missing > 0) lines.push(q.missing + ' day' + (q.missing > 1 ? 's' : '') + ' missing in the last 90 days.');
  const c = qualData && place && qualData.countries[place.iso];
  if (c) {
    lines.push(place.area ? 'This is one area. Single areas are noisier than the country average.' : 'The country value averages ' + (countries[place.iso] ? nAreas[place.iso] : c.panel) + ' of ' + c.areas + ' areas.');
    if (c.neg >= 0.01) lines.push((c.neg * 100).toFixed(0) + '% of district days in this country have a negative value, so single districts are very noisy.');
  }
  return lines.join('\n');
}
function badge(q, withWord, tip) {
  const NS = 'http://www.w3.org/2000/svg', s = document.createElement('span');
  s.className = 'qb'; s.title = tip || '';
  s.setAttribute('role', 'img'); s.setAttribute('aria-label', q ? 'Data quality ' + QUAL[q.lvl] : 'Data quality not rated');
  if (!q) { s.append(txt('span', '—')); return s; }
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', '16'); svg.setAttribute('height', '12'); svg.setAttribute('viewBox', '0 0 16 12'); svg.setAttribute('aria-hidden', 'true');
  [0, 1, 2].forEach((k) => {
    const r = document.createElementNS(NS, 'rect');
    r.setAttribute('x', k * 6); r.setAttribute('width', 4); r.setAttribute('y', 12 - (4 + k * 4)); r.setAttribute('height', 4 + k * 4); r.setAttribute('rx', 1); r.setAttribute('fill', 'currentColor');
    if (k > q.lvl) r.setAttribute('opacity', '0.25');
    svg.append(r);
  });
  s.append(svg);
  if (withWord) s.append(txt('span', QUAL[q.lvl], 'qw'));
  return s;
}

/* ---------- ring glyph: the split by distance from home ---------- */
function ring(shares, color, size) {
  const s = shares.map((v) => (isNaN(v) ? 0 : Math.max(0, v))), tot = d3.sum(s) || 1, r = size / 2;
  const arc = d3.arc().innerRadius(r * 0.5).outerRadius(r).padAngle(0.03);
  const op = [1, 0.58, 0.32, 0.16];
  const svg = d3.create('svg').attr('width', size).attr('height', size).attr('viewBox', [-r, -r, size, size].join(' ')).attr('aria-hidden', 'true');
  d3.pie().sort(null).value((d) => d)(s.map((v) => v / tot)).forEach((p, i) => svg.append('path').attr('d', arc(p)).style('fill', color).style('opacity', op[i]));
  svg.append('circle').attr('r', r * 0.16).style('fill', color);
  return svg.node();
}

/* ---------- statistics ---------- */
function weekly(s) {
  const end = +utc(meta.last_date), sums = new Array(7).fill(0), cnt = new Array(7).fill(0);
  for (let i = 0; i < s.x.length; i++) {
    if (s.x[i] > end - 84 * DAY && s.x[i] <= end && !isNaN(s.y[i][0])) { const w = wdIdx(s.x[i]); sums[w] += s.y[i][0]; cnt[w]++; }
  }
  if (cnt.some((c) => c < 4)) return null;
  const mean = sums.map((t, w) => t / cnt[w]), avg = d3.mean(mean);
  return { dev: mean.map((m) => (m - avg) * 100), swing: (d3.max(mean) - d3.min(mean)) * 100, peak: mean.indexOf(d3.max(mean)), low: mean.indexOf(d3.min(mean)) };
}
function computeStats() {
  const end = +utc(meta.last_date);
  stats = Object.keys(countries).map((iso) => {
    const s = countries[iso];
    const now = [0, 1, 2, 3].map((b) => meanWin(s, b, end, 7));
    const prev = meanWin(s, 0, end - 7 * DAY, 7), wk = weekly(s);
    return { iso, name: names[iso] || iso, now, chg: (now[0] - prev) * 100, n: nAreas[iso], swing: wk ? wk.swing : NaN, peak: wk ? WD[wk.peak] : '—', q: quality(s, 0), neg: qualData && qualData.countries[iso] ? qualData.countries[iso].neg : NaN };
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
  /* Count every area in the data. The same total appears in the intro. */
  worldAreas = qualData ? d3.sum(Object.values(qualData.countries), (c) => c.areas) : stats.reduce((n, r) => n + (r.n || 0), 0);
}
/* Unusual days come from data/derived/events.json, made by the daily job. */
function loadEventsData(ev) {
  const key = (d) => +utc(d);
  evOwn = {}; evShared = new Map(); anoms = []; syncDays = [];
  if (!ev) return;
  for (const [iso, list] of Object.entries(ev.countries || {})) {
    evOwn[iso] = new Map(list.map(([d, z, res, val, usual]) => [key(d), { z, res, val, usual }]));
    list.forEach(([d, z, res, val, usual]) => anoms.push({ iso, name: names[iso] || iso, x: key(d), val, usual, res, z }));
  }
  anoms.sort((a, b) => Math.abs(b.z) - Math.abs(a.z));
  for (const [d, n, up, down] of ev.days || []) evShared.set(key(d), { n, up, down });
  syncDays = [...evShared.entries()].map(([x, v]) => [x, v.n]).sort((a, b) => b[1] - a[1]);
  evMeta = ev;
}

/* ---------- place bar and editor ---------- */
function shares7(s) { const end = +utc(meta.last_date); return [0, 1, 2, 3].map((b) => meanWin(s, b, end, 7)); }
function renderBar() {
  const chips = $('chips'); clear(chips);
  places.forEach((p, i) => {
    const w = div('chip'), b = document.createElement('button');
    w.style.setProperty('--c', PCOL[i]); w.dataset.open = String(editing === i);
    b.type = 'button'; b.className = 'chipmain';
    b.setAttribute('aria-expanded', String(editing === i));
    const label = state.labels && state.labels[i] ? state.labels[i] : placeName(p, null);
    b.setAttribute('aria-label', 'Edit ' + label);
    b.append(ring(state.series && state.series[i] ? shares7(state.series[i]) : [0.4, 0.55, 0.04, 0.01], PCOL[i], 22), txt('span', label, 'lab'));
    if (state.series && state.series[i]) { const q = quality(state.series[i], band); b.append(badge(q, false, qualText(q, band, p))); }
    b.title = label;
    b.onclick = () => (editing === i ? closeEditor() : openEditor(i));
    w.append(b);
    if (places.length > 2) {
      const x = document.createElement('button');
      x.type = 'button'; x.className = 'chipx'; x.textContent = '\u00d7';
      x.setAttribute('aria-label', 'Remove ' + label); x.title = 'Remove ' + label;
      x.onclick = () => { places.splice(i, 1); closeEditor(); update(); };
      w.append(x);
    }
    chips.append(w);
  });
  $('addPlace').disabled = places.length >= MAX_PLACES;
}
function openEditor(i) {
  editing = i;
  const box = $('editor'); clear(box); box.hidden = false;
  const lc = document.createElement('label'); lc.append('Country');
  const cs = document.createElement('select'); cs.className = 'sel';
  Object.keys(names).filter((k) => countries[k]).sort((a, b) => names[a].localeCompare(names[b])).forEach((k) => cs.append(new Option(names[k], k)));
  lc.append(cs);
  const la = document.createElement('label'); la.append('District');
  const as = document.createElement('select'); as.className = 'sel'; la.append(as);
  const acts = div('acts');
  const done = txt('button', 'Done', 'btn solid'); done.type = 'button'; done.onclick = closeEditor; acts.append(done);
  box.append(lc, la, acts);
  editor = { i, cs, as };
  cs.value = places[i].iso;
  cs.onchange = () => { places[i] = { iso: cs.value, area: '' }; fillAreas(); update(); };
  as.onchange = () => { places[i].area = as.value; update(); };
  fillAreas();
  renderBar();
  cs.focus();
}
function closeEditor() { editing = -1; editor = null; $('editor').hidden = true; clear($('editor')); renderBar(); }
function fillAreas() {
  if (!editor) return;
  const { i, cs, as } = editor, p = places[i];
  cs.value = p.iso;
  clear(as); as.append(new Option('Whole country (average of districts)', '')); as.disabled = true;
  loadAreas(p.iso).then((m) => {
    if (!editor || editor.i !== i || places[i] !== p) return;
    const list = [...m.values()], cnt = {};
    list.forEach((a) => { cnt[a.name] = (cnt[a.name] || 0) + 1; });
    const hasL2 = list.some((a) => a.level === 2);
    clear(as); as.append(new Option('Whole country (average of districts)', ''));
    list.sort((a, b) => a.name.localeCompare(b.name)).forEach((a) => {
      let label = a.name;
      if (hasL2 && a.level < 2) label += ' (region)';
      if (cnt[a.name] > 1) label += ', ' + a.id;
      as.append(new Option(label, a.id));
    });
    as.value = p.area; as.disabled = false;
  });
}
function addPlace() {
  if (places.length >= MAX_PLACES) return;
  const used = new Set(places.map((x) => x.iso));
  const next = SUGGEST.find((k) => !used.has(k) && countries[k]) || Object.keys(countries).find((k) => !used.has(k));
  places.push({ iso: next, area: '' });
  update();
  openEditor(places.length - 1);
}

/* ---------- chart helpers ---------- */
function axes(svg, x, y, W, H, m, fmtY) {
  svg.append('g').selectAll('line').data(y.ticks(5)).join('line')
    .attr('x1', m.l).attr('x2', W - m.r).attr('y1', (d) => y(d)).attr('y2', (d) => y(d)).style('stroke', 'var(--grid)');
  svg.append('g').selectAll('text').data(y.ticks(5)).join('text')
    .attr('x', m.l - 8).attr('y', (d) => y(d) + 4).attr('text-anchor', 'end').text(fmtY);
  const ticks = x.ticks(Math.max(2, Math.floor((W - m.l - m.r) / 80))), shown = [];
  ticks.forEach((d) => { if (!shown.length || x(d) - x(shown[shown.length - 1]) >= 62) shown.push(d); });
  if (shown.length > 1 && x(shown[shown.length - 1]) > W - m.r - 24 && x(shown[shown.length - 1]) - x(shown[shown.length - 2]) < 62) shown.splice(shown.length - 2, 1);
  svg.append('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', H - m.b).attr('y2', H - m.b).style('stroke', 'var(--axis)');
  svg.append('g').selectAll('text').data(shown).join('text')
    .attr('x', (d) => Math.min(x(d), W - m.r)).attr('y', H - 9).attr('text-anchor', 'middle').text(fmtD);
}
function tipFor(el) {
  let tip = el.querySelector('.tip');
  if (!tip) { tip = div('tip'); tip.hidden = true; el.append(tip); }
  return tip;
}
function showTip(el, tip, px, py, head, rows) {
  clear(tip);
  if (head) tip.append(txt('div', head, 'd'));
  rows.forEach((r) => {
    const row = div('r'), l = document.createElement('span');
    if (r.c) { const i = document.createElement('i'); i.style.background = r.c; l.append(i); }
    l.append(r.t); row.append(l, txt('b', r.v || '')); tip.append(row);
  });
  tip.hidden = false;
  const w = tip.offsetWidth, left = px + 16 + w > el.clientWidth ? px - w - 14 : px + 16;
  tip.style.left = Math.max(0, left) + 'px'; tip.style.top = Math.max(0, py - 10) + 'px';
}
function smoothPoints(s, b) {
  let val = (i) => s.y[i][b];
  if (view === 'change') {
    const u = usual(s, b);
    if (!u) return [];
    val = (i) => (s.y[i][b] - u[wdIdx(s.x[i])]) * 100;
  }
  const pts = [];
  for (let i = 0; i < s.x.length; i++) {
    if (isNaN(s.y[i][b])) continue;
    if (!smooth) { pts.push({ x: s.x[i], y: val(i), raw: val(i) }); continue; }
    let t = 0, c = 0;
    for (let j = 0; j <= i; j++) if (s.x[j] > s.x[i] - 7 * DAY && !isNaN(s.y[j][b])) { t += val(j); c++; }
    pts.push({ x: s.x[i], y: t / c, raw: val(i) });
  }
  return pts;
}
const fmtPoint = (v) => (view === 'change' ? fmtDev(v) + ' pts' : fmtVal(v, band));

/* ---------- compare chart and table ---------- */
function drawCompare(series, labels) {
  const el = $('cmpChart'); clear(el);
  const lines = series.map((s, i) => ({ pts: smoothPoints(s, band), col: PCOL[i], name: labels[i] }));
  const all = lines.flatMap((l) => l.pts);
  if (!all.length) { el.append(txt('p', 'No data for this selection.', 'loading')); return; }
  const W = Math.max(el.clientWidth, 300), wide = W > 560, H = 330, m = { t: 14, r: wide ? 124 : 14, b: 30, l: 52 };
  const chg = view === 'change';
  const xs = d3.extent(all, (p) => p.x), ys = d3.extent(chg ? all.map((p) => p.y).concat(0) : all.map((p) => p.y)), pad = (ys[1] - ys[0]) * 0.12 || (chg ? 0.2 : 0.005);
  const x = d3.scaleUtc().domain(xs).range([m.l, W - m.r]);
  const y = d3.scaleLinear().domain([ys[0] - pad, ys[1] + pad]).nice().range([H - m.b, m.t]);
  const fy = chg ? d3.format('+.1f') : (ys[1] < 0.05 ? pct2 : pct1);
  const svg = d3.create('svg').attr('viewBox', '0 0 ' + W + ' ' + H).attr('role', 'img')
    .attr('aria-label', 'Line chart of the ' + (chg ? 'change from the usual level of the ' + SHORT[band] + ' share' : SHORT[band] + ' share') + ' over time for ' + labels.join(', ') + '. The table below gives the latest values.');
  axes(svg, x, y, W, H, m, fy);
  if (chg) {
    svg.append('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(0)).attr('y2', y(0)).style('stroke', 'var(--ink2)').style('stroke-width', 1.2);
  }
  const showEv = evOn && band === 0 && evMeta;
  if (showEv) {
    evShared.forEach((v, t) => {
      if (t < xs[0] - DAY / 2 || t > xs[1] + DAY / 2) return;
      const x0 = x(t - DAY / 2), w = Math.max(3, x(t + DAY / 2) - x0);
      svg.append('rect').attr('x', x0).attr('y', m.t).attr('width', w).attr('height', H - m.t - m.b).style('fill', 'var(--ink)').style('opacity', 0.1);
      svg.append('text').attr('x', x0 + w / 2).attr('y', m.t + 11).attr('text-anchor', 'middle').style('fill', 'var(--ink2)').style('font-size', '11px').style('font-weight', '600')
        .style('paint-order', 'stroke').style('stroke', 'var(--paper)').style('stroke-width', 3).text(v.n);
    });
  }
  const evNote = $('evNote');
  evNote.textContent = showEv
    ? 'Rings mark days when the share at home was far from usual for that weekday, for a whole country. Grey bars mark days when ' + evMeta.shared_min + ' or more countries were unusual at once. The number shows how many.'
    : (evOn && evMeta && band !== 0 ? 'Unusual days are marked on the 0 km share only.' : '');
  const animate = !drewOnce && !reduceMotion;
  const line = d3.line().x((p) => x(p.x)).y((p) => y(p.y));
  for (const l of lines) {
    let run = [], prev = null;
    const flush = () => {
      if (run.length > 1) {
        const path = svg.append('path').attr('d', line(run)).style('fill', 'none').style('stroke', l.col).style('stroke-width', 2.25).style('stroke-linejoin', 'round');
        if (animate) { const len = path.node().getTotalLength(); path.attr('class', 'draw').style('stroke-dasharray', len).style('--len', len); }
      }
      run = [];
    };
    for (const p of l.pts) {
      if (prev && p.x - prev.x > 3 * DAY) {
        flush();
        svg.append('line').attr('x1', x(prev.x)).attr('y1', y(prev.y)).attr('x2', x(p.x)).attr('y2', y(p.y)).style('stroke', l.col).style('stroke-width', 1.5).style('stroke-dasharray', '2 4').style('opacity', 0.7);
      }
      run.push(p); prev = p;
    }
    flush();
  }
  drewOnce = true;
  if (showEv) {
    lines.forEach((l, i) => {
      const ev = !places[i].area ? evOwn[places[i].iso] : null;
      if (!ev) return;
      l.pts.forEach((p) => {
        if (!ev.has(p.x)) return;
        svg.append('circle').attr('cx', x(p.x)).attr('cy', y(p.y)).attr('r', 6.5).style('fill', 'var(--paper)').style('stroke', l.col).style('stroke-width', 2);
        svg.append('circle').attr('cx', x(p.x)).attr('cy', y(p.y)).attr('r', 2.4).style('fill', l.col);
      });
    });
  }
  if (wide) {
    const ends = lines.map((l) => ({ l, p: l.pts[l.pts.length - 1] })).filter((e) => e.p).sort((a, b) => y(a.p.y) - y(b.p.y));
    let last = -1e9;
    ends.forEach((e) => { e.ly = Math.max(y(e.p.y), last + 15); last = e.ly; });
    ends.forEach((e) => {
      svg.append('circle').attr('cx', x(e.p.x)).attr('cy', y(e.p.y)).attr('r', 3.5).style('fill', e.l.col);
      svg.append('text').attr('class', 'strong').attr('x', x(e.p.x) + 10).attr('y', e.ly + 4).text(short(e.l.name, 17));
    });
  }
  const cross = svg.append('g').style('display', 'none');
  cross.append('line').attr('y1', m.t).attr('y2', H - m.b).style('stroke', 'var(--ink2)').style('stroke-dasharray', '2 3');
  const dots = lines.map((l) => cross.append('circle').attr('r', 4.5).style('fill', l.col).style('stroke', 'var(--paper)').style('stroke-width', 2));
  const tip = tipFor(el), bis = d3.bisector((p) => p.x).center;
  svg.append('rect').attr('x', m.l).attr('y', m.t).attr('width', W - m.l - m.r).attr('height', H - m.t - m.b).style('fill', 'transparent')
    .on('pointermove', (ev) => {
      const [px, py] = d3.pointer(ev), t = +x.invert(px), rows = [], extra = [];
      let cx = null, head = null, firstX = null;
      lines.forEach((l, i) => {
        const p = l.pts[bis(l.pts, t)];
        if (!p) { dots[i].style('display', 'none'); return; }
        dots[i].style('display', null).attr('cx', x(p.x)).attr('cy', y(p.y));
        if (cx === null) { cx = x(p.x); head = fmtDW(new Date(p.x)) + (wdIdx(p.x) >= 5 ? ' (weekend)' : ''); firstX = p.x; }
        rows.push({ c: l.col, t: short(l.name, 22), v: fmtPoint(smooth ? p.y : p.raw) });
        const eo = showEv && !places[i].area && evOwn[places[i].iso] && evOwn[places[i].iso].get(p.x);
        if (eo) extra.push({ c: l.col, t: short(l.name, 16) + ' unusual day', v: fmtDev(eo.res) + ' pts vs usual' });
      });
      if (cx === null) return;
      const sh = showEv && evShared.get(firstX);
      if (sh) extra.push({ c: 'var(--ink2)', t: 'Countries unusual', v: String(sh.n) });
      rows.push(...extra);
      cross.style('display', null).select('line').attr('x1', cx).attr('x2', cx);
      showTip(el, tip, cx, py, head, rows);
    }).on('pointerleave', () => { cross.style('display', 'none'); tip.hidden = true; });
  el.prepend(svg.node());
}
function drawCompareTable(series, labels) {
  const end = +utc(meta.last_date), t = $('cmpTable'); clear(t);
  t.classList.toggle('dense', labels.length > 4);
  const th = document.createElement('thead'), tr = document.createElement('tr');
  const chg = view === 'change';
  tr.append(txt('th', chg ? 'Latest 7 days, change from usual (points)' : 'Latest 7 days'));
  labels.forEach((l, i) => { const h = document.createElement('th'), d = txt('span', '', 'dot'); d.style.background = PCOL[i]; h.append(d, l); tr.append(h); });
  th.append(tr); t.append(th);
  const tb = document.createElement('tbody');
  for (let b = 0; b < 5; b++) {
    const vals = series.map((s) => (chg ? devWin(s, b, end, 7) : meanWin(s, b, end, 7))), r = document.createElement('tr');
    r.append(txt('td', SHORT[b]));
    vals.forEach((v, i) => {
      const td = txt('td', chg ? (isNaN(v) ? '—' : fmtDev(v)) : fmtVal(v, b));
      if (!chg && i > 0 && !isNaN(v - vals[0])) td.append(txt('span', pp((v - vals[0]) * 100), 'diff'));
      r.append(td);
    });
    tb.append(r);
  }
  const qr = document.createElement('tr'), qs = series.map((s) => quality(s, band));
  qr.append(txt('td', 'Data quality, ' + SHORT[band]));
  qs.forEach((q, i) => {
    const td = document.createElement('td');
    td.append(badge(q, true, qualText(q, band, places[i])));
    if (q) td.append(txt('span', '±' + q.sigma.toFixed(2) + ' pts a day', 'cellsub'));
    qr.append(td);
  });
  tb.append(qr);
  t.append(tb);
  const note = $('cmpNote'); clear(note);
  const lowNotes = () => qs.forEach((q, i) => {
    if (!q || q.lvl > 0) return;
    const e = div(); e.style.setProperty('--c', PCOL[i]);
    e.textContent = labels[i] + ' has low data quality on the ' + SHORT[band] + ' share. Treat small changes as noise.';
    note.append(e);
  });
  if (chg) {
    series.forEach((s, i) => {
      const d = devWin(s, band, end, 7), e = div(); e.style.setProperty('--c', PCOL[i]);
      e.textContent = isNaN(d)
        ? labels[i] + ' has too little data between ' + fmtDY(utc(BASE[0])) + ' and ' + fmtDY(utc(BASE[1])) + ' to set a usual level.'
        : labels[i] + (Math.abs(d) < 0.05 ? ' is at its usual level' : ' is ' + Math.abs(d).toFixed(1) + ' points ' + (d >= 0 ? 'above' : 'below') + ' its usual level') + ' on the ' + SHORT[band] + ' share, latest 7 days.';
      note.append(e);
    });
    lowNotes();
    return;
  }
  const base = meanWin(series[0], band, end, 7);
  for (let i = 1; i < series.length; i++) {
    const d = meanWin(series[i], band, end, 7) - base;
    if (isNaN(d)) continue;
    const s = div(); s.style.setProperty('--c', PCOL[i]);
    s.textContent = labels[i] + ' is ' + Math.abs(d * 100).toFixed(1) + ' points ' + (d >= 0 ? 'above' : 'below') + ' ' + labels[0] + ' on the ' + SHORT[band] + ' share, latest 7 days.';
    note.append(s);
  }
  lowNotes();
}

/* ---------- headline figures ---------- */
function drawKpis() {
  const el = $('kpis'); clear(el);
  const s = worldSeries, end = +utc(meta.last_date);
  [[0, true], [2, false], [3, false]].forEach(([b, goodUp]) => {
    const now = meanWin(s, b, end, 7), prev = meanWin(s, b, end - 7 * DAY, 7), c = (now - prev) * 100;
    const d = div('stat');
    d.append(txt('div', SHORT[b] + ', world average, latest 7 days', 'lab'), txt('div', fmtVal(now, b), 'val'));
    const cls = isNaN(c) ? 'flat' : Math.abs(c) < 0.1 ? 'flat' : ((c > 0) === goodUp ? 'good' : 'bad');
    d.append(txt('div', isNaN(c) ? '—' : pp(c) + ' points on the 7 days before', 'chg ' + cls));
    el.append(d);
  });
  const d = div('stat');
  d.append(txt('div', 'Coverage', 'lab'), txt('div', String(stats.length), 'val'),
    txt('div', 'countries, ' + worldAreas.toLocaleString('en-US') + ' areas. The world average uses the ' + ranked.length + ' with ' + MIN_AREAS + '+ areas.', 'chg flat'));
  el.append(d);
}

/* ---------- analyses ---------- */
function drawRhythm(series, labels) {
  const el = $('rhythmChart'); clear(el);
  const wk = series.map(weekly), all = wk.flatMap((w) => (w ? w.dev : []));
  if (!all.length) { el.append(txt('p', 'Not enough daily data for this selection.', 'loading')); return; }
  const W = Math.max(el.clientWidth, 300), H = 260, m = { t: 12, r: 16, b: 30, l: 48 };
  const x = d3.scalePoint().domain(WD).range([m.l + 16, W - m.r - 16]);
  const ext = d3.extent(all), pad = Math.max(0.3, (ext[1] - ext[0]) * 0.15);
  const y = d3.scaleLinear().domain([Math.min(ext[0] - pad, -0.5), Math.max(ext[1] + pad, 0.5)]).nice().range([H - m.b, m.t]);
  const svg = d3.create('svg').attr('viewBox', '0 0 ' + W + ' ' + H).attr('role', 'img').attr('aria-label', "Share at home by day of the week, relative to each place's weekly average");
  svg.append('g').selectAll('line').data(y.ticks(5)).join('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', (d) => y(d)).attr('y2', (d) => y(d)).style('stroke', (d) => (d === 0 ? 'var(--axis)' : 'var(--grid)'));
  svg.append('g').selectAll('text').data(y.ticks(5)).join('text').attr('x', m.l - 8).attr('y', (d) => y(d) + 4).attr('text-anchor', 'end').text((d) => (d > 0 ? '+' : '') + d.toFixed(1));
  svg.append('g').selectAll('text').data(WD).join('text').attr('x', (d) => x(d)).attr('y', H - 9).attr('text-anchor', 'middle').text((d) => d);
  const tip = tipFor(el);
  wk.forEach((w, i) => {
    if (!w) return;
    svg.append('path').attr('d', d3.line().x((_, k) => x(WD[k])).y((d) => y(d))(w.dev)).style('fill', 'none').style('stroke', PCOL[i]).style('stroke-width', 2.25);
    w.dev.forEach((d, k) => svg.append('path').attr('transform', 'translate(' + x(WD[k]) + ',' + y(d) + ')').attr('d', symPath(i, 64)).style('fill', PCOL[i]).style('stroke', 'var(--paper)').style('stroke-width', 1.2));
  });
  svg.append('g').selectAll('rect').data(WD).join('rect').attr('x', (d) => x(d) - x.step() / 2).attr('width', x.step()).attr('y', m.t).attr('height', H - m.t - m.b).style('fill', 'transparent')
    .on('pointermove', (ev, d) => {
      const k = WD.indexOf(d), [px, py] = d3.pointer(ev, el);
      showTip(el, tip, px, py, d, wk.map((w, i) => (w ? { c: PCOL[i], t: short(labels[i], 22), v: (w.dev[k] > 0 ? '+' : '') + w.dev[k].toFixed(2) + ' pts' } : null)).filter(Boolean));
    }).on('pointerleave', () => { tip.hidden = true; });
  el.prepend(svg.node());
  const note = $('rhythmNote'); clear(note);
  wk.forEach((w, i) => {
    const li = div(); li.style.setProperty('--c', PCOL[i]);
    li.textContent = w ? labels[i] + ' swings ' + w.swing.toFixed(1) + ' points across the week, highest on ' + WD[w.peak] + ' and lowest on ' + WD[w.low] + '.' : labels[i] + ' has too little daily data.';
    note.append(li);
  });
}
function pearson(a, b) {
  const ma = d3.mean(a), mb = d3.mean(b);
  let n = 0, da = 0, db = 0;
  a.forEach((v, i) => { n += (v - ma) * (b[i] - mb); da += (v - ma) ** 2; db += (b[i] - mb) ** 2; });
  return n / Math.sqrt(da * db);
}
function drawScatter() {
  const el = $('scatterChart'); clear(el);
  const W = Math.max(el.clientWidth, 300), H = 340, m = { t: 12, r: 18, b: 44, l: 54 };
  const pts = ranked.map((r) => ({ iso: r.iso, name: r.name, x: r.now[0], y: r.now[2] + r.now[3] })).filter((p) => !isNaN(p.x) && !isNaN(p.y));
  const x = d3.scaleLinear().domain(d3.extent(pts, (p) => p.x)).nice().range([m.l, W - m.r]);
  const y = d3.scaleLinear().domain([0, d3.max(pts, (p) => p.y)]).nice().range([H - m.b, m.t]);
  const svg = d3.create('svg').attr('viewBox', '0 0 ' + W + ' ' + H).attr('role', 'img').attr('aria-label', 'Scatter of countries by share at home and share on trips of 10 km or more');
  svg.append('g').selectAll('line').data(y.ticks(5)).join('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', (d) => y(d)).attr('y2', (d) => y(d)).style('stroke', 'var(--grid)');
  svg.append('g').selectAll('text').data(y.ticks(5)).join('text').attr('x', m.l - 8).attr('y', (d) => y(d) + 4).attr('text-anchor', 'end').text(d3.format('.0%'));
  svg.append('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', H - m.b).attr('y2', H - m.b).style('stroke', 'var(--axis)');
  svg.append('g').selectAll('text').data(x.ticks(6)).join('text').attr('x', (d) => x(d)).attr('y', H - m.b + 16).attr('text-anchor', 'middle').text(d3.format('.0%'));
  svg.append('text').attr('x', (m.l + W - m.r) / 2).attr('y', H - 6).attr('text-anchor', 'middle').text('Share of pings at home');
  svg.append('text').attr('transform', 'rotate(-90)').attr('x', -(m.t + H - m.b) / 2).attr('y', 13).attr('text-anchor', 'middle').text('Share on trips of 10 km or more');
  const sel = (p) => places.findIndex((q) => q.iso === p.iso), tip = tipFor(el);
  const tipOf = (ev, p) => { const [px, py] = d3.pointer(ev, el); showTip(el, tip, px, py, p.name, [{ t: 'At home', v: pct1(p.x) }, { t: 'Trips of 10 km or more', v: pct1(p.y) }]); };
  svg.append('g').selectAll('circle').data(pts.filter((p) => sel(p) < 0)).join('circle')
    .attr('cx', (p) => x(p.x)).attr('cy', (p) => y(p.y)).attr('r', 4).style('fill', 'var(--bar)').style('opacity', 0.8).style('cursor', 'pointer')
    .on('pointermove', tipOf).on('pointerleave', () => { tip.hidden = true; }).on('click', (_, p) => setFirst(p.iso));
  const g = svg.append('g');
  pts.filter((p) => sel(p) >= 0).forEach((p) => {
    const k = sel(p);
    g.append('path').attr('transform', 'translate(' + x(p.x) + ',' + y(p.y) + ')').attr('d', symPath(k, 150)).style('fill', PCOL[k]).style('stroke', 'var(--paper)').style('stroke-width', 1.5).style('cursor', 'pointer')
      .on('pointermove', tipOf).on('pointerleave', () => { tip.hidden = true; }).on('click', () => setFirst(p.iso));
    g.append('text').attr('class', 'strong').attr('x', x(p.x) + 11).attr('y', y(p.y) + 4).text(p.name);
  });
  el.prepend(svg.node());
  const r = pearson(pts.map((p) => p.x), pts.map((p) => p.y)), top = pts.slice().sort((a, b) => b.y - a.y).slice(0, 3);
  const note = $('scatterNote'); clear(note);
  note.append(txt('div', 'Across ' + pts.length + ' countries, more time at home goes with ' + (r < 0 ? 'fewer' : 'more') + ' longer trips (correlation ' + r.toFixed(2) + ').'));
  note.append(txt('div', 'Most trips of 10 km or more: ' + top.map((p) => p.name + ' ' + pct1(p.y)).join(', ') + '.'));
}
function drawSpread(maps) {
  const el = $('spreadChart'); clear(el);
  const end = +utc(meta.last_date), seen = new Set(), rows = [];
  places.forEach((p, i) => {
    if (seen.has(p.iso)) return; seen.add(p.iso);
    const all = [...maps[i].values()], fin = d3.max(all, (a) => a.level);
    const list = all.filter((a) => a.level === fin).map((a) => ({ id: a.id, name: a.name, v: meanWin(a.series, 0, end, 7) })).filter((a) => !isNaN(a.v));
    if (list.length > 1) rows.push({ iso: p.iso, list, picks: places.map((q, k) => (q.iso === p.iso && q.area ? [q.area, k] : null)).filter(Boolean), first: i });
  });
  const note = $('spreadNote'); clear(note);
  if (!rows.length) { el.append(txt('p', 'The places you chose have too few districts for a spread.', 'loading')); return; }
  const W = Math.max(el.clientWidth, 300), rh = 80, H = rows.length * rh + 34, ml = 142, mr = 18;
  const ext = d3.extent(rows.flatMap((r) => r.list.map((a) => a.v)));
  const x = d3.scaleLinear().domain(ext).nice().range([ml, W - mr]);
  const svg = d3.create('svg').attr('viewBox', '0 0 ' + W + ' ' + H).attr('role', 'img').attr('aria-label', 'Share at home across districts, one row per country');
  svg.append('g').selectAll('line').data(x.ticks(6)).join('line').attr('x1', (d) => x(d)).attr('x2', (d) => x(d)).attr('y1', 4).attr('y2', H - 26).style('stroke', 'var(--grid)');
  svg.append('g').selectAll('text').data(x.ticks(6)).join('text').attr('x', (d) => x(d)).attr('y', H - 9).attr('text-anchor', 'middle').text(d3.format('.0%'));
  const tip = tipFor(el);
  rows.forEach((r, ri) => {
    const cy = ri * rh + rh / 2 + 4, vs = r.list.map((a) => a.v), med = d3.median(vs), q1 = d3.quantile(vs, 0.25), q3 = d3.quantile(vs, 0.75);
    const lo = r.list.reduce((a, b) => (b.v < a.v ? b : a)), hi = r.list.reduce((a, b) => (b.v > a.v ? b : a));
    svg.append('text').attr('class', 'strong').attr('x', ml - 12).attr('y', cy - 8).attr('text-anchor', 'end').text(short(names[r.iso] || r.iso, 19));
    svg.append('text').attr('x', ml - 12).attr('y', cy + 8).attr('text-anchor', 'end').text(r.list.length.toLocaleString('en-US') + ' districts');
    svg.append('text').attr('x', ml - 12).attr('y', cy + 22).attr('text-anchor', 'end').text('range ' + ((hi.v - lo.v) * 100).toFixed(1) + ' points');
    svg.append('rect').attr('x', x(q1)).attr('width', Math.max(1, x(q3) - x(q1))).attr('y', cy - 28).attr('height', 56).style('fill', 'var(--grid)');
    svg.append('line').attr('x1', x(med)).attr('x2', x(med)).attr('y1', cy - 31).attr('y2', cy + 31).style('stroke', 'var(--ink2)').style('stroke-width', 2);
    const picked = new Map(r.picks), big = r.list.length > 500;
    svg.append('g').selectAll('circle').data(r.list.filter((a) => !picked.has(a.id))).join('circle')
      .attr('cx', (a) => x(a.v)).attr('cy', (a, k) => cy + (((k * 47) % 100) / 100 - 0.5) * 44).attr('r', big ? 1.7 : 2.8).style('fill', 'var(--bar)').style('opacity', big ? 0.55 : 0.85)
      .on('pointermove', (ev, a) => { const [px, py] = d3.pointer(ev, el); showTip(el, tip, px, py, a.name, [{ t: 'At home', v: pct1(a.v) }]); }).on('pointerleave', () => { tip.hidden = true; });
    r.list.filter((a) => picked.has(a.id)).forEach((a) => {
      const k = picked.get(a.id);
      svg.append('path').attr('transform', 'translate(' + x(a.v) + ',' + cy + ')').attr('d', symPath(k, 170)).style('fill', PCOL[k]).style('stroke', 'var(--paper)').style('stroke-width', 1.5)
        .on('pointermove', (ev) => { const [px, py] = d3.pointer(ev, el); showTip(el, tip, px, py, a.name, [{ c: PCOL[k], t: 'At home', v: pct1(a.v) }]); }).on('pointerleave', () => { tip.hidden = true; });
    });
    const s = div(); s.style.setProperty('--c', PCOL[r.first]);
    s.textContent = (names[r.iso] || r.iso) + ': the middle half of districts sits between ' + pct1(q1) + ' and ' + pct1(q3) + '. Lowest is ' + lo.name + ' at ' + pct1(lo.v) + ', highest ' + hi.name + ' at ' + pct1(hi.v) + '.';
    note.append(s);
  });
  el.prepend(svg.node());
}
function drawAnoms() {
  const t = $('anomTable'); clear(t);
  const only = $('anomOnly').checked, isos = new Set(places.map((p) => p.iso));
  const rows = anoms.filter((a) => !only || isos.has(a.iso)).slice(0, 12);
  const th = document.createElement('thead'), tr = document.createElement('tr');
  ['Date', 'Country', 'At home', 'Usual for that weekday', 'Difference (pts)', 'Strength'].forEach((h) => tr.append(txt('th', h)));
  th.append(tr); t.append(th);
  const tb = document.createElement('tbody');
  rows.forEach((a) => {
    const row = document.createElement('tr'); row.className = 'click'; row.tabIndex = 0;
    [fmtDY(new Date(a.x)), a.name, pct1(a.val), pct1(a.usual), pp(a.res), Math.abs(a.z).toFixed(0) + '×'].forEach((v) => row.append(txt('td', v)));
    row.onclick = () => setFirst(a.iso);
    row.onkeydown = (e) => { if (e.key === 'Enter') setFirst(a.iso); };
    tb.append(row);
  });
  if (!rows.length) { const row = document.createElement('tr'); row.append(txt('td', 'No unusual days for the countries you are comparing.')); tb.append(row); }
  t.append(tb);
  const note = $('syncNote'); clear(note);
  if (syncDays.length) note.append(txt('div', 'Days when ' + (evMeta ? evMeta.shared_min : 5) + ' or more countries were unusual at once: ' + syncDays.slice(0, 6).map(([x, n]) => fmtDY(new Date(x)) + ' (' + n + ')').join(', ') + '.'));
}
/* ---------- local hotspots ---------- */
const HOT_WHAT = { home: 'Share at home', long: 'Trips of 10 km or more' };
function buildHotSelect() {
  const sel = $('hotCountry'); clear(sel);
  sel.append(new Option('Choose a country', ''));
  ranked.slice().sort((a, b) => a.name.localeCompare(b.name)).forEach((r) => {
    const n = hotData && hotData.countries[r.iso] ? hotData.countries[r.iso].length : 0;
    sel.append(new Option(r.name + (n ? ' (' + n + ')' : ''), r.iso));
  });
  sel.onchange = () => { hotIso = sel.value || null; drawHotspots(); };
}
function setFirstArea(iso, aid) {
  places[0] = { iso, area: aid };
  if (editing === 0) closeEditor();
  update();
  $('compare').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
}
function drawHotspots() {
  const sec = $('hotspots');
  if (!hotData) { sec.hidden = true; return; }
  const sel = $('hotCountry'), iso = hotIso || places[0].iso;
  sel.value = [...sel.options].some((o) => o.value === iso) ? iso : '';
  const t = $('hotTable'); clear(t);
  const list = hotData.countries[sel.value] || [];
  const th = document.createElement('thead'), tr = document.createElement('tr');
  ['Where', 'What changed', 'Dates', 'Change', 'Strength'].forEach((h) => tr.append(txt('th', h)));
  th.append(tr); t.append(th);
  const tb = document.createElement('tbody');
  list.forEach(([label, , metric, s, e, k, rel, z, val, usual, members]) => {
    const row = document.createElement('tr'); row.className = 'click'; row.tabIndex = 0;
    const where = document.createElement('td'), nm = txt('strong', k > 1 ? label + ' and ' + (k - 1) + ' nearby area' + (k > 2 ? 's' : '') : label);
    where.append(nm);
    if (k > 1) {
      const others = members.slice(1).map((m) => m[1]), more = k - 1 - others.length;
      where.append(txt('span', 'Also ' + others.join(', ') + (more > 0 ? ' and ' + more + ' more' : ''), 'cellsub'));
    }
    const chg = document.createElement('td');
    chg.append(txt('span', fmtDev(rel) + ' pts'), txt('span', 'from ' + pct1(usual) + ' to ' + pct1(val), 'cellsub'));
    [where, txt('td', HOT_WHAT[metric]), txt('td', s === e ? fmtDY(utc(s)) : fmtD(utc(s)) + ' to ' + fmtDY(utc(e))), chg, txt('td', Math.abs(z).toFixed(0) + '×')]
      .forEach((c) => row.append(c));
    row.title = 'Load ' + members[0][1] + ' as the first place';
    const go = () => setFirstArea(sel.value, members[0][0]);
    row.onclick = go; row.onkeydown = (ev) => { if (ev.key === 'Enter') go(); };
    tb.append(row);
  });
  if (!list.length) {
    const row = document.createElement('tr'), td = txt('td', sel.value ? 'No hotspots in the last ' + hotData.recent_days + ' days.' : 'Choose a country with at least ' + MIN_AREAS + ' areas.');
    td.colSpan = 5; row.append(td); tb.append(row);
  }
  t.append(tb);
}

/* ---------- area by date heatmap ---------- */
const HEAT_MAX_ROWS = 600;
let heatIso = null, heatMode = null, heatRemove = true, heatToken = 0, heatCache = null;
const parentOf = (id) => id.split('_')[0].split('.').slice(0, -1).join('.');
function heatPalette() {
  const css = getComputedStyle(document.documentElement), c = (k) => css.getPropertyValue(k).trim();
  const lo = d3.interpolateRgb(c('--raised'), c('--pos')), hi = d3.interpolateRgb(c('--raised'), c('--neg')), pal = [];
  for (let k = -64; k <= 64; k++) pal.push(k < 0 ? lo(-k / 64) : hi(k / 64));
  return pal;
}
function buildHeatSelect() {
  const sel = $('heatCountry'); clear(sel);
  sel.append(new Option('Choose a country', ''));
  ranked.slice().sort((a, b) => a.name.localeCompare(b.name)).forEach((r) => sel.append(new Option(r.name, r.iso)));
  sel.onchange = () => { heatIso = sel.value || null; heatMode = null; drawHeatmap(); };
  $('heatRows').onchange = (e) => { heatMode = e.target.value; drawHeatmap(); };
  $('heatRemove').onchange = (e) => { heatRemove = e.target.checked; drawHeatmap(); };
}
/* One row per area (or per region) and one column per day. Values are points above or below the usual level. */
function heatMatrix(iso, areaMap) {
  const xs = countries[iso].x, nC = xs.length, col = new Map(xs.map((t, i) => [t, i]));
  const finest = d3.max([...areaMap.values()], (a) => a.level);
  let rows = [];
  for (const a of areaMap.values()) {
    if (a.level !== finest) continue;
    const u = usual(a.series, band);
    if (!u) continue;
    const dev = new Float32Array(nC).fill(NaN), lvl = new Float32Array(nC).fill(NaN);
    let have = 0;
    a.series.x.forEach((t, i) => {
      const c = col.get(t), v = a.series.y[i][band];
      if (c !== undefined && !isNaN(v)) { dev[c] = (v - u[wdIdx(t)]) * 100; lvl[c] = v; have++; }
    });
    if (have >= 0.5 * nC) rows.push({ id: a.id, name: a.name, dev, lvl });
  }
  rows.sort((p, q) => p.id.localeCompare(q.id, undefined, { numeric: true }));
  const nAreas = rows.length;
  if (heatRemove) {
    for (let c = 0; c < nC; c++) {
      const vals = []; rows.forEach((r) => { if (!isNaN(r.dev[c])) vals.push(r.dev[c]); });
      if (vals.length < 10) continue;
      const m = d3.median(vals); rows.forEach((r) => { if (!isNaN(r.dev[c])) r.dev[c] -= m; });
    }
  }
  const groups = d3.group(rows, (r) => parentOf(r.id));
  const canRegions = groups.size >= 3 && groups.size < nAreas;
  const canAreas = nAreas <= HEAT_MAX_ROWS;
  let mode = heatMode === 'regions' && canRegions ? 'regions' : heatMode === 'areas' && canAreas ? 'areas' : (canAreas ? 'areas' : 'regions');
  if (mode === 'regions' && !canRegions) mode = 'areas';
  if (mode === 'regions') {
    rows = [...groups.entries()].sort((p, q) => p[0].localeCompare(q[0], undefined, { numeric: true })).map(([pid, mem]) => {
      const dev = new Float32Array(nC).fill(NaN), lvl = new Float32Array(nC).fill(NaN);
      for (let c = 0; c < nC; c++) {
        let t = 0, l = 0, k = 0;
        mem.forEach((r) => { if (!isNaN(r.dev[c])) { t += r.dev[c]; l += r.lvl[c]; k++; } });
        if (k >= 0.5 * mem.length) { dev[c] = t / k; lvl[c] = l / k; }
      }
      return { id: pid, name: 'Region ' + pid + ', ' + mem.length + ' areas', dev, lvl, example: mem.slice(0, 3).map((r) => r.name).join(', ') };
    });
  }
  const vals = []; rows.forEach((r) => r.dev.forEach((v) => { if (!isNaN(v)) vals.push(Math.abs(v)); }));
  vals.sort((a, b) => a - b);
  const q = vals.length ? d3.quantileSorted(vals, 0.98) : 1, floor = band <= 1 ? 1 : 0.5;
  return { rows, mode, nAreas, canRegions, canAreas, xs, col, clip: Math.max(floor, Math.ceil(q * 2) / 2) };
}
function renderHeat(box, M, iso) {
  clear(box);
  const rows = M.rows, n = rows.length, xs = M.xs, pal = heatPalette();
  const W = Math.max(box.clientWidth, 320), plotH = Math.max(140, Math.min(560, n * 6)), rowH = plotH / n, labels = rowH >= 11;
  const m = { l: labels ? 150 : 10, r: 10, t: 16, b: 26 }, H = m.t + plotH + m.b, dpr = window.devicePixelRatio || 1;
  const cv = document.createElement('canvas');
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.width = W + 'px'; cv.style.height = H + 'px';
  cv.setAttribute('role', 'img');
  cv.setAttribute('aria-label', 'Heatmap of the change from the usual ' + SHORT[band] + ' share for each ' + (M.mode === 'regions' ? 'region' : 'area') + ' of ' + (names[iso] || iso) + ', by day. Colour shows points below or above the usual level. The unusual days and hotspots tables give the same findings as text.');
  const ctx = cv.getContext('2d'); ctx.scale(dpr, dpr);
  const css = getComputedStyle(document.documentElement), ink = css.getPropertyValue('--ink').trim(), ink2 = css.getPropertyValue('--ink2').trim(), axis = css.getPropertyValue('--axis').trim();
  const t0 = xs[0], t1 = xs[xs.length - 1], days = Math.round((t1 - t0) / DAY) + 1, dayW = (W - m.l - m.r) / days;
  const xAt = (t) => m.l + ((t - t0) / DAY) * dayW;
  for (let r = 0; r < n; r++) {
    const y = m.t + r * rowH, dev = rows[r].dev;
    for (let c = 0; c < xs.length; c++) {
      const v = dev[c];
      if (isNaN(v)) continue;
      ctx.fillStyle = pal[Math.max(-64, Math.min(64, Math.round((v / M.clip) * 64))) + 64];
      ctx.fillRect(xAt(xs[c]), y, dayW + 0.6, rowH + 0.6);
    }
  }
  ctx.font = '12px Barlow, sans-serif'; ctx.fillStyle = ink2;
  if (labels) { ctx.textAlign = 'right'; rows.forEach((r, i) => ctx.fillText(short(r.name, 22), m.l - 6, m.t + i * rowH + rowH / 2 + 4)); }
  const sc = d3.scaleUtc().domain([new Date(t0), new Date(t1)]).range([m.l + dayW / 2, W - m.r - dayW / 2]);
  ctx.textAlign = 'center'; ctx.strokeStyle = axis; ctx.lineWidth = 1;
  let lastX = -1e9;
  sc.ticks(Math.max(2, Math.floor((W - m.l - m.r) / 80))).forEach((d) => {
    const x = sc(d); if (x - lastX < 62) return; lastX = x;
    ctx.beginPath(); ctx.moveTo(x, m.t + plotH); ctx.lineTo(x, m.t + plotH + 4); ctx.stroke(); ctx.fillText(fmtD(d), x, m.t + plotH + 18);
  });
  const evs = band === 0 && evOn && evOwn[iso];
  if (evs) {
    ctx.fillStyle = ink;
    evs.forEach((_, t) => { const x = xAt(t) + dayW / 2; ctx.beginPath(); ctx.moveTo(x - 4, 3); ctx.lineTo(x + 4, 3); ctx.lineTo(x, 11); ctx.closePath(); ctx.fill(); });
  }
  box.append(cv);
  const hl = div('heathl'); hl.hidden = true; box.append(hl);
  const tip = tipFor(box);
  const out = () => { hl.hidden = true; tip.hidden = true; };
  cv.onpointerleave = out;
  cv.onpointermove = (ev) => {
    const rc = cv.getBoundingClientRect(), px = ev.clientX - rc.left, py = ev.clientY - rc.top;
    const ci = Math.floor((px - m.l) / dayW), ri = Math.floor((py - m.t) / rowH);
    if (ci < 0 || ci >= days || ri < 0 || ri >= n) return out();
    const t = t0 + ci * DAY, idx = M.col.get(t), row = rows[ri];
    if (idx === undefined || isNaN(row.dev[idx])) return out();
    hl.hidden = false; hl.style.left = m.l + ci * dayW + 'px'; hl.style.top = m.t + ri * rowH + 'px'; hl.style.width = Math.max(dayW, 2) + 'px'; hl.style.height = Math.max(rowH, 2) + 'px';
    const tr = [{ t: short(row.name, 34), v: '' }, { t: heatRemove ? 'Beyond the country' : 'Change from usual', v: fmtDev(row.dev[idx]) + ' pts' }, { t: 'Level', v: fmtVal(row.lvl[idx], band) }];
    if (row.example) tr.push({ t: 'For example', v: short(row.example, 30) });
    showTip(box, tip, px, py, fmtDW(new Date(t)) + (wdIdx(t) >= 5 ? ' (weekend)' : ''), tr);
  };
  const lg = $('heatLegend'); clear(lg);
  const bar = div('grad'); bar.style.background = 'linear-gradient(to right,' + [0, 16, 32, 48, 64, 80, 96, 112, 128].map((k) => pal[k]).join(',') + ')';
  const cl = M.clip === 1 ? '1 point' : M.clip + ' points';
  lg.append(txt('span', 'At least ' + cl + ' below usual'), bar, txt('span', 'At least ' + cl + ' above usual'));
  const note = $('heatNote'); clear(note);
  note.append(txt('div', M.mode === 'regions' ? 'Each row is one region, the mean of its areas. ' + (names[iso] || iso) + ' has ' + M.nAreas + ' areas.' : 'Each row is one area. ' + (names[iso] || iso) + ' has ' + M.nAreas + ' areas.'));
  note.append(txt('div', heatRemove ? 'The chart removes the change of the whole country on each day. Clear the box to see it.' : 'The colours include the change of the whole country. Tick the box to see only the local differences.'));
  note.append(txt('div', 'Empty columns are days with no data.'));
  if (evs) note.append(txt('div', 'Triangles above the chart mark days when the whole country was unusual.'));
  const qc = qualData && qualData.countries[iso];
  if (qc && qc.neg >= 0.1) note.append(txt('div', (qc.neg * 100).toFixed(0) + '% of area days in this country have a negative value. Expect speckle in single rows.'));
}
async function drawHeatmap() {
  const my = ++heatToken, sel = $('heatCountry'), iso = heatIso || places[0].iso, box = $('heatChart');
  sel.value = [...sel.options].some((o) => o.value === iso) ? iso : '';
  const rowsSel = $('heatRows');
  if (!sel.value) { clear(box); box.append(txt('p', 'Choose a country with at least ' + MIN_AREAS + ' areas.', 'loading')); clear($('heatLegend')); clear($('heatNote')); rowsSel.disabled = true; return; }
  const key = [sel.value, band, heatRemove, heatMode].join('|');
  let M = heatCache && heatCache.key === key ? heatCache.M : null;
  if (!M) {
    clear(box); box.append(txt('p', 'Loading areas…', 'loading'));
    const map = await loadAreas(sel.value).catch(() => null);
    if (my !== heatToken) return;
    if (!map || !map.size) { clear(box); box.append(txt('p', 'No area data for this country.', 'loading')); return; }
    M = heatMatrix(sel.value, map);
    heatCache = { key, M };
  }
  clear(rowsSel);
  if (M.canAreas) rowsSel.append(new Option('Areas', 'areas'));
  if (M.canRegions) rowsSel.append(new Option('Regions', 'regions'));
  rowsSel.value = M.mode; rowsSel.disabled = rowsSel.options.length < 2;
  $('heatRemove').checked = heatRemove;
  renderHeat(box, M, sel.value);
}

/* ---------- similar places ---------- */
const SIM_DAYS = 91, SIM_MIN_COMMON = 56;
let simCache = null, simTypical = null, simIso = null, simMethod = 'routine';
/* Features of each ranked country over the last SIM_DAYS days.
   prof: weekday profile of the home share and of trips of 10 km or more, in points around the weekly mean.
   mv: daily home share minus the usual for the weekday, minus the slow trend (rolling median of 21 days). */
function simFeatures() {
  if (simCache) return simCache;
  const end = +utc(meta.last_date), start = end - (SIM_DAYS - 1) * DAY, out = {};
  ranked.forEach((r) => {
    const s = countries[r.iso], idx = [];
    for (let i = 0; i < s.x.length; i++) if (s.x[i] >= start && s.x[i] <= end) idx.push(i);
    let prof = [];
    for (const b of [0, 4]) {
      const by = Array.from({ length: 7 }, () => []);
      idx.forEach((i) => { if (!isNaN(s.y[i][b])) by[wdIdx(s.x[i])].push(s.y[i][b]); });
      if (by.some((a) => a.length < 8)) { prof = null; break; }
      const m = by.map((a) => d3.mean(a)), avg = d3.mean(m);
      m.forEach((v) => prof.push((v - avg) * 100));
    }
    const by = Array.from({ length: 7 }, () => []);
    idx.forEach((i) => { if (!isNaN(s.y[i][0])) by[wdIdx(s.x[i])].push(s.y[i][0]); });
    let mv = null;
    if (by.every((a) => a.length >= 8)) {
      const med = by.map((a) => d3.median(a)), arr = new Array(SIM_DAYS).fill(NaN);
      idx.forEach((i) => { if (!isNaN(s.y[i][0])) arr[Math.round((s.x[i] - start) / DAY)] = s.y[i][0] - med[wdIdx(s.x[i])]; });
      mv = arr.map((v, k) => {
        if (isNaN(v)) return NaN;
        const w = [];
        for (let j = Math.max(0, k - 10); j <= Math.min(SIM_DAYS - 1, k + 10); j++) if (!isNaN(arr[j])) w.push(arr[j]);
        return w.length >= 8 ? (v - d3.median(w)) * 100 : NaN;
      });
    }
    out[r.iso] = { prof, mv };
  });
  simCache = out;
  return out;
}
const simGap = (a, b) => Math.sqrt(d3.mean(a.map((v, i) => (v - b[i]) ** 2)));
function simCorr(a, b) {
  let n = 0, sa = 0, sb = 0;
  for (let k = 0; k < a.length; k++) if (!isNaN(a[k]) && !isNaN(b[k])) { n++; sa += a[k]; sb += b[k]; }
  if (n < SIM_MIN_COMMON) return NaN;
  const ma = sa / n, mb = sb / n;
  let saa = 0, sbb = 0, sab = 0;
  for (let k = 0; k < a.length; k++) if (!isNaN(a[k]) && !isNaN(b[k])) { saa += (a[k] - ma) ** 2; sbb += (b[k] - mb) ** 2; sab += (a[k] - ma) * (b[k] - mb); }
  return sab / Math.sqrt(saa * sbb);
}
function simMatches(iso, method) {
  const F = simFeatures(), base = F[iso];
  if (!base || !(method === 'routine' ? base.prof : base.mv)) return null;
  const list = [];
  for (const [k, f] of Object.entries(F)) {
    if (k === iso) continue;
    if (method === 'routine') { if (f.prof) list.push({ iso: k, score: simGap(base.prof, f.prof) }); }
    else if (f.mv) { const r = simCorr(base.mv, f.mv); if (!isNaN(r)) list.push({ iso: k, score: r }); }
  }
  list.sort((a, b) => (method === 'routine' ? a.score - b.score : b.score - a.score));
  return list.slice(0, 8);
}
function simTypicalGap() {
  if (simTypical !== null) return simTypical;
  const ps = Object.values(simFeatures()).map((f) => f.prof).filter(Boolean), g = [];
  for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) g.push(simGap(ps[i], ps[j]));
  simTypical = d3.median(g);
  return simTypical;
}
function spark(a, b) {
  const W = 132, H = 34, vals = a.concat(b).filter((v) => !isNaN(v)), y = d3.scaleLinear().domain(d3.extent(vals)).range([H - 3, 3]);
  const x = d3.scaleLinear().domain([0, a.length - 1]).range([2, W - 2]);
  const svg = d3.create('svg').attr('width', W).attr('height', H).attr('viewBox', '0 0 ' + W + ' ' + H).attr('aria-hidden', 'true').style('display', 'block');
  const ln = d3.line().defined((v) => !isNaN(v)).x((_, i) => x(i)).y((v) => y(v));
  svg.append('path').attr('d', ln(a)).style('fill', 'none').style('stroke', 'var(--ink2)').style('stroke-width', 1.4).style('opacity', 0.8);
  svg.append('path').attr('d', ln(b)).style('fill', 'none').style('stroke', 'var(--ink)').style('stroke-width', 1.6);
  return svg.node();
}
function addCountry(iso) {
  if (!places.some((p) => p.iso === iso && !p.area)) {
    if (places.length >= MAX_PLACES) places[places.length - 1] = { iso, area: '' }; else places.push({ iso, area: '' });
  }
  closeEditor();
  update();
  $('compare').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
}
function buildSimSelect() {
  const sel = $('simCountry'); clear(sel);
  sel.append(new Option('Choose a country', ''));
  ranked.slice().sort((a, b) => a.name.localeCompare(b.name)).forEach((r) => sel.append(new Option(r.name, r.iso)));
  sel.onchange = () => { simIso = sel.value || null; drawSimilar(); };
  $('simMethod').onchange = (e) => { simMethod = e.target.value; drawSimilar(); };
}
function drawSimilar() {
  const sel = $('simCountry'), iso = simIso || places[0].iso, t = $('simTable'), note = $('simNote');
  sel.value = [...sel.options].some((o) => o.value === iso) ? iso : '';
  $('simMethod').value = simMethod;
  clear(t); clear(note);
  const routine = simMethod === 'routine', tb = document.createElement('tbody');
  const msg = (text) => { const r = document.createElement('tr'), td = txt('td', text); td.colSpan = 3; r.append(td); tb.append(r); t.append(tb); };
  if (!sel.value) return msg('Choose a country with at least ' + MIN_AREAS + ' areas.');
  const list = simMatches(sel.value, simMethod), F = simFeatures(), base = F[sel.value];
  if (!list) return msg('There is not enough daily data for this country to find matches.');
  const th = document.createElement('thead'), tr = document.createElement('tr');
  ['Country', routine ? 'Gap in the weekly shape' : 'Match (correlation)', routine ? 'Mon to Sun' : 'Last 91 days'].forEach((h) => tr.append(txt('th', h)));
  th.append(tr); t.append(th);
  list.forEach((m) => {
    const row = document.createElement('tr'); row.className = 'click'; row.tabIndex = 0;
    const word = routine ? '' : (m.score >= 0.6 ? 'Strong' : m.score >= 0.4 ? 'Moderate' : 'Weak');
    const sc = document.createElement('td'); sc.append(txt('span', routine ? m.score.toFixed(2) + ' pts' : m.score.toFixed(2)));
    if (word) sc.append(txt('span', word, 'cellsub'));
    const sp = document.createElement('td'); sp.append(spark(routine ? base.prof.slice(0, 7) : base.mv, routine ? F[m.iso].prof.slice(0, 7) : F[m.iso].mv));
    row.append(txt('td', names[m.iso] || m.iso), sc, sp);
    row.title = 'Add ' + (names[m.iso] || m.iso) + ' to the comparison';
    const go = () => addCountry(m.iso);
    row.onclick = go; row.onkeydown = (e) => { if (e.key === 'Enter') go(); };
    tb.append(row);
  });
  t.append(tb);
  note.append(txt('div', 'In the small charts, ' + (names[sel.value] || sel.value) + ' is grey and the match is black.'));
  if (routine) note.append(txt('div', 'For scale, the median gap between any two countries is ' + simTypicalGap().toFixed(2) + ' points.'));
  else if (list.length && list[0].score < 0.4) note.append(txt('div', 'No country moves closely with ' + (names[sel.value] || sel.value) + '. The best match is weak.'));
  else note.append(txt('div', 'Shared weather, seasons and public holidays can all cause a match.'));
}

function hbar(el, rows, fmt, fillFn, strokeFn, diverge) {
  clear(el);
  if (!rows.length) return;
  const W = Math.max(el.clientWidth, 280), rh = 20, H = rows.length * rh + 10, mgL = 128, mgR = 52;
  const vs = rows.filter((r) => !r.gap).map((r) => r.v), ext = d3.extent(vs);
  const x = d3.scaleLinear().domain(diverge ? [Math.min(0, ext[0]), Math.max(0, ext[1])] : [Math.min(0, ext[0]), ext[1]]).nice().range([mgL, W - mgR]);
  const svg = d3.create('svg').attr('viewBox', '0 0 ' + W + ' ' + H).attr('role', 'img').attr('aria-label', 'Bar chart by country');
  rows.forEach((r, i) => {
    const g = svg.append('g').attr('transform', 'translate(0,' + (i * rh + 4) + ')');
    if (r.gap) { g.append('text').attr('x', mgL - 8).attr('y', 13).attr('text-anchor', 'end').text('…'); return; }
    g.style('cursor', 'pointer');
    const x0 = x(0), x1 = x(r.v), isSel = places.some((p) => p.iso === r.iso);
    g.append('text').attr('class', isSel ? 'strong' : null).attr('x', mgL - 8).attr('y', 13).attr('text-anchor', 'end').text(short(r.label, 19));
    g.append('rect').attr('x', Math.min(x0, x1)).attr('y', 3).attr('width', Math.max(1, Math.abs(x1 - x0))).attr('height', rh - 7).attr('rx', 1.5).style('fill', fillFn(r)).style('stroke', strokeFn(r)).style('stroke-width', 2);
    g.append('text').attr('x', r.v >= 0 ? x1 + 5 : x0 + 5).attr('y', 13).text(fmt(r.v));
    g.append('title').text(r.label + ': ' + fmt(r.v));
    g.on('click', () => setFirst(r.iso));
  });
  el.append(svg.node());
}
function drawRankShift() {
  const selIdx = (r) => places.findIndex((p) => p.iso === r.iso);
  const byHome = ranked.slice().sort((a, b) => b.now[0] - a.now[0]);
  const rows = byHome.slice(0, 12).map((r) => ({ label: r.name, iso: r.iso, v: r.now[0] })).concat([{ gap: true }], byHome.slice(-12).map((r) => ({ label: r.name, iso: r.iso, v: r.now[0] })));
  hbar($('rankChart'), rows, pct1, (r) => (selIdx(r) >= 0 ? PCOL[selIdx(r)] : 'var(--bar)'), () => 'none', false);
  const byChg = ranked.filter((r) => !isNaN(r.chg)).sort((a, b) => b.chg - a.chg);
  const sh = byChg.slice(0, 10).map((r) => ({ label: r.name, iso: r.iso, v: r.chg })).concat([{ gap: true }], byChg.slice(-10).map((r) => ({ label: r.name, iso: r.iso, v: r.chg })));
  hbar($('shiftChart'), sh, (v) => pp(v), (r) => (r.v >= 0 ? 'var(--pos)' : 'var(--neg)'), (r) => (selIdx(r) >= 0 ? 'var(--ink)' : 'none'), true);
}
function drawTable() {
  const t = $('allTable'); clear(t);
  const cols = [['name', 'Country'], ['n', 'Areas'], ['home', '0 km'], ['short', '0–10 km'], ['mid', '10–100 km'], ['far', '100+ km'], ['chg', 'Change (pts)'], ['swing', 'Swing (pts)'], ['peak', 'Peak day'], ['qual', 'Quality'], ['neg', 'Negative district values']];
  const val = (r, k) => ({ name: r.name, n: r.n, home: r.now[0], short: r.now[1], mid: r.now[2], far: r.now[3], chg: r.chg, swing: r.swing, peak: r.peak, qual: r.q ? r.q.lvl + 1 - Math.min(r.q.rel, 1) / 2 : -1, neg: r.neg })[k];
  const th = document.createElement('thead'), tr = document.createElement('tr');
  cols.forEach(([k, h]) => {
    const c = txt('th', h + (sortKey === k ? (sortDir > 0 ? ' ▲' : ' ▼') : '')); c.className = 'sortable'; c.tabIndex = 0;
    c.setAttribute('aria-sort', sortKey === k ? (sortDir > 0 ? 'ascending' : 'descending') : 'none');
    const go = () => { if (sortKey === k) sortDir = -sortDir; else { sortKey = k; sortDir = k === 'name' ? 1 : -1; } drawTable(); };
    c.onclick = go; c.onkeydown = (e) => { if (e.key === 'Enter') go(); };
    tr.append(c);
  });
  th.append(tr); t.append(th);
  const f = $('search').value.trim().toLowerCase(), hide = $('hideSmall').checked;
  const rows = stats.filter((r) => (!hide || r.n >= MIN_AREAS) && (!f || r.name.toLowerCase().includes(f) || r.iso.toLowerCase() === f))
    .sort((a, b) => { const x = val(a, sortKey), y = val(b, sortKey); return (typeof x === 'string' ? x.localeCompare(y) : (isNaN(x) ? -1e9 : x) - (isNaN(y) ? -1e9 : y)) * sortDir; });
  const tb = document.createElement('tbody');
  rows.forEach((r) => {
    const row = document.createElement('tr'); row.className = 'click'; row.tabIndex = 0;
    [r.name, String(r.n), pct1(r.now[0]), pct1(r.now[1]), pct2(r.now[2]), pct2(r.now[3]), isNaN(r.chg) ? '—' : pp(r.chg), isNaN(r.swing) ? '—' : r.swing.toFixed(1), r.peak].forEach((v) => row.append(txt('td', v)));
    const qc = document.createElement('td'); qc.append(badge(r.q, true, qualText(r.q, 0, { iso: r.iso, area: '' }))); row.append(qc);
    row.append(txt('td', isNaN(r.neg) ? '—' : (r.neg * 100).toFixed(r.neg > 0 && r.neg < 0.01 ? 1 : 0) + '%'));
    row.onclick = () => setFirst(r.iso);
    row.onkeydown = (e) => { if (e.key === 'Enter') setFirst(r.iso); };
    tb.append(row);
  });
  t.append(tb);
}

/* ---------- map ---------- */
let tab = 'dash', geoLoad = null, mapPath = null, mapSvg = null, mapZoom = null, mapW = 0, mapDay = -1, mapTimer = 0, mapVals = new Map();
function loadGeo() {
  if (!geoLoad) geoLoad = fetchJSON('data/geo/countries.json').catch((e) => { geoLoad = null; throw e; });
  return geoLoad;
}
function mapFmt(v) { return view === 'change' ? pp(v) + ' points' : fmtVal(v, band); }
function mapValues() {
  const end = +utc(worldSeries.d[mapDay]), win = smooth ? 7 : 1, out = new Map();
  for (const r of stats) {
    const s = countries[r.iso];
    out.set(r.iso, { v: view === 'change' ? devWin(s, band, end, win) : meanWin(s, band, end, win), few: r.n < MIN_AREAS, name: r.name, n: r.n });
  }
  return out;
}
function mapToggle(iso) {
  if (!countries[iso]) return;
  const i = places.findIndex((p) => p.iso === iso && !p.area);
  if (i >= 0) { if (places.length <= 2) return; places.splice(i, 1); }
  else if (places.length >= MAX_PLACES) places[places.length - 1] = { iso, area: '' };
  else places.push({ iso, area: '' });
  closeEditor();
  update();
}
function mapTip(e, iso) {
  const box = $('mapChart'), o = mapVals.get(iso), [px, py] = d3.pointer(e, box), inCmp = places.some((p) => p.iso === iso && !p.area);
  const rows = [];
  if (!o) rows.push({ t: 'No data for this country' });
  else if (isNaN(o.v)) rows.push({ t: 'No value for this day' });
  else {
    rows.push({ t: view === 'change' ? 'Change from usual' : 'Share of pings, ' + SHORT[band], v: mapFmt(o.v) });
    rows.push({ t: 'Areas in the average', v: String(o.n) });
    if (o.few) rows.push({ t: 'Fewer than ' + MIN_AREAS + ' areas. Treat the value with care.' });
  }
  if (o) rows.push({ t: inCmp ? (places.length > 2 ? 'Click to remove from the comparison' : 'The comparison needs two places') : 'Click to add to the comparison' });
  showTip(box, tipFor(box), px, py, names[iso] || iso, rows);
}
function paintMap() {
  if (!mapSvg || mapDay < 0) return;
  mapVals = mapValues();
  const css = getComputedStyle(document.documentElement), c = (k) => css.getPropertyValue(k).trim();
  const good = [...mapVals.values()].filter((o) => !o.few && !isNaN(o.v)).map((o) => o.v).sort(d3.ascending);
  let color, lo, hi, stops;
  if (view === 'change') {
    const m = Math.max(0.5, d3.quantile(good.map(Math.abs).sort(d3.ascending), 0.95) || 0.5);
    lo = -m; hi = m;
    const below = d3.interpolateLab(c('--raised'), c('--pos')), above = d3.interpolateLab(c('--raised'), c('--neg'));
    color = (v) => (v < 0 ? below(Math.min(1, -v / m)) : above(Math.min(1, v / m)));
    stops = d3.range(-4, 5).map((k) => color((k / 4) * m));
  } else {
    lo = d3.quantile(good, 0.05); hi = d3.quantile(good, 0.95);
    if (!(hi > lo)) hi = lo + 1e-4;
    const ramp = d3.interpolateLab(c('--raised'), c('--p6'));
    color = (v) => ramp(0.1 + 0.9 * Math.max(0, Math.min(1, (v - lo) / (hi - lo))));
    stops = d3.range(0, 9).map((k) => color(lo + ((hi - lo) * k) / 8));
  }
  mapSvg.selectAll('path.c').style('fill', (d) => {
    const o = mapVals.get(d.properties.iso);
    if (!o || isNaN(o.v)) return 'var(--grid)';
    return o.few ? 'url(#mapHatch)' : color(o.v);
  });
  const feats = new Map(); mapSvg.selectAll('path.c').each((d) => feats.set(d.properties.iso, d));
  const sel = [...new Set(places.filter((p) => !p.area).map((p) => p.iso))].map((i) => feats.get(i)).filter(Boolean);
  mapSvg.select('g.sel').selectAll('path').data(sel, (d) => d.properties.iso).join('path').attr('class', 'o').attr('d', (d) => mapPath(d));
  const dayStr = worldSeries.d[mapDay];
  $('mapDay').value = String(mapDay);
  $('mapDayLab').textContent = (smooth ? '7 days to ' : '') + fmtDW(utc(dayStr));
  /* Legend */
  const lg = $('mapLegend'); clear(lg);
  const bar = div('grad'); bar.style.background = 'linear-gradient(to right,' + stops.join(',') + ')';
  const fmtEnd = (v) => (view === 'change' ? pp(v) : fmtVal(v, band));
  lg.append(txt('span', fmtEnd(lo)), bar, txt('span', fmtEnd(hi)));
  if (view === 'change') lg.append(txt('span', 'Blue is below usual. Red is above usual. Points are percentage points.'));
  const k1 = document.createElement('span'), k2 = document.createElement('span');
  k1.append(Object.assign(document.createElement('i'), { className: 'swatch few' }), 'Fewer than ' + MIN_AREAS + ' areas');
  k2.append(Object.assign(document.createElement('i'), { className: 'swatch none' }), 'No data');
  lg.append(k1, k2);
  /* Lists */
  const rows = [...mapVals].filter(([, o]) => !o.few && !isNaN(o.v)).sort((a, b) => b[1].v - a[1].v);
  const lists = $('mapLists'); clear(lists);
  const mk = (title, arr) => {
    const w = div(); w.append(txt('h3', title));
    arr.forEach(([iso, o]) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'mapitem' + (places.some((p) => p.iso === iso && !p.area) ? ' on' : '');
      b.append(txt('span', o.name), txt('b', mapFmt(o.v)));
      b.onclick = () => mapToggle(iso);
      w.append(b);
    });
    return w;
  };
  if (rows.length >= 10) {
    lists.append(mk(view === 'change' ? 'Furthest above usual' : 'Highest', rows.slice(0, 5)), mk(view === 'change' ? 'Furthest below usual' : 'Lowest', rows.slice(-5).reverse()));
  }
  $('mapIntro').textContent = (view === 'change'
    ? 'This map colours each country by how far it is from its usual level, in percentage points. The usual level is the mean for the same weekday from ' + fmtDY(utc(BASE[0])) + ' to ' + fmtDY(utc(BASE[1])) + '. '
    : 'This map colours each country by the share of pings in one distance band. A stronger colour means a higher share. ')
    + 'The band is ' + SHORT[band] + '. Change it in the top bar. Move the day slider or press Play to see the map change over time. Drag to pan and use the buttons to zoom. Click a country to add it to the comparison. Outlined countries are in the comparison.';
  $('mapNote').textContent = 'The colour scale runs from the 5th to the 95th percentile of the countries shown, so a few extreme countries do not wash out the rest. A hatched country has fewer than ' + MIN_AREAS + ' areas, so its average is unreliable. Small territories show when you zoom in. Each country value is the plain average of its areas and is not weighted by population.';
}
async function drawMap() {
  if (tab !== 'map') return;
  const box = $('mapChart');
  let g;
  try { g = await loadGeo(); } catch (e) { box.textContent = 'The map outlines could not be loaded.'; return; }
  const W = Math.round(box.clientWidth);
  if (!W) return;
  if (mapSvg && W === mapW && box.contains(mapSvg.node())) { paintMap(); return; }
  mapW = W;
  clear(box);
  const proj = d3.geoEqualEarth().fitWidth(W, g), path = d3.geoPath(proj), H = Math.ceil(path.bounds(g)[1][1]) + 2;
  const svg = d3.select(box).append('svg').attr('viewBox', '0 0 ' + W + ' ' + H).attr('role', 'img')
    .attr('aria-label', 'World map coloured by the chosen measure. The lists beside the map give the highest and lowest countries.');
  mapSvg = svg; mapPath = path;
  const pat = svg.append('defs').append('pattern').attr('id', 'mapHatch').attr('width', 5).attr('height', 5).attr('patternUnits', 'userSpaceOnUse').attr('patternTransform', 'rotate(45)');
  pat.append('rect').attr('width', 5).attr('height', 5).style('fill', 'var(--grid)');
  pat.append('line').attr('x1', 0).attr('y1', 0).attr('x2', 0).attr('y2', 5).style('stroke', 'var(--axis)').style('stroke-width', 1.5);
  const root = svg.append('g');
  root.append('g').attr('class', 'cs').selectAll('path').data(g.features).join('path').attr('class', 'c').attr('d', path)
    .on('pointerenter', function () { d3.select(this).raise(); })
    .on('pointermove', (e, d) => mapTip(e, d.properties.iso))
    .on('pointerleave', () => { const t = box.querySelector('.tip'); if (t) t.hidden = true; })
    .on('click', (e, d) => mapToggle(d.properties.iso));
  root.append('g').attr('class', 'sel');
  mapZoom = d3.zoom().scaleExtent([1, 12]).extent([[0, 0], [W, H]]).translateExtent([[0, 0], [W, H]])
    .filter((e) => (e.type === 'wheel' ? e.ctrlKey || e.metaKey : !e.button))
    .on('zoom', (e) => root.attr('transform', e.transform));
  svg.call(mapZoom);
  paintMap();
}
function mapZoomBy(k) {
  if (!mapSvg) return;
  (reduceMotion ? mapSvg : mapSvg.transition().duration(250)).call(mapZoom.scaleBy, k);
}
function stopPlay() { clearInterval(mapTimer); mapTimer = 0; $('mapPlay').textContent = 'Play'; }
function setupMap() {
  const last = worldSeries.d.length - 1;
  mapDay = last;
  $('mapDay').max = String(last); $('mapDay').value = String(last);
  $('mapDay').oninput = (e) => { mapDay = +e.target.value; paintMap(); };
  $('mapPlay').onclick = () => {
    if (mapTimer) { stopPlay(); return; }
    if (mapDay >= last) mapDay = 0;
    $('mapPlay').textContent = 'Pause';
    mapTimer = setInterval(() => { if (mapDay >= last) { stopPlay(); return; } mapDay++; paintMap(); }, 170);
  };
  $('mapIn').onclick = () => mapZoomBy(1.7);
  $('mapOut').onclick = () => mapZoomBy(1 / 1.7);
  $('mapReset').onclick = () => { if (mapSvg) (reduceMotion ? mapSvg : mapSvg.transition().duration(250)).call(mapZoom.transform, d3.zoomIdentity); };
  const tabs = ['tabDash', 'tabMap'];
  tabs.forEach((id, i) => {
    $(id).onclick = () => switchTab(i ? 'map' : 'dash');
    $(id).onkeydown = (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const j = (i + 1) % 2; $(tabs[j]).focus(); switchTab(j ? 'map' : 'dash');
    };
  });
}
function setTabUI() {
  $('mainDash').hidden = tab !== 'dash'; $('mainMap').hidden = tab !== 'map';
  [['tabDash', 'dash'], ['tabMap', 'map']].forEach(([id, t]) => { $(id).setAttribute('aria-selected', String(tab === t)); $(id).tabIndex = tab === t ? 0 : -1; });
  if (tab !== 'map') stopPlay();
}
function switchTab(t) {
  tab = t === 'map' ? 'map' : 'dash';
  setTabUI();
  update();
}

/* ---------- orchestration ---------- */
function setFirst(iso) {
  places[0] = { iso, area: '' };
  if (editing === 0) closeEditor();
  update();
  $('compare').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
}
function saveHash() {
  const p = new URLSearchParams({ p: places.map((x) => x.iso + (x.area ? ':' + x.area : '')).join(','), band: band, view: view });
  if (tab === 'map') p.set('tab', 'map');
  history.replaceState(null, '', '#' + p.toString());
}
async function update() {
  const my = ++token;
  $('evt').disabled = band !== 0;
  saveHash();
  renderBar();
  const [series, maps] = await Promise.all([Promise.all(places.map(getSeries)), Promise.all(places.map((p) => loadAreas(p.iso)))]);
  if (my !== token) return;
  const labels = places.map((p, i) => placeName(p, maps[i]));
  state = { series, labels, maps };
  renderBar();
  if (tab === 'map') { drawMap(); return; }
  $('cmpIntro').textContent = view === 'change'
    ? 'This chart shows how far each place is from its usual level, in percentage points. The usual level is the mean for the same weekday from ' + fmtDY(utc(BASE[0])) + ' to ' + fmtDY(utc(BASE[1])) + '. Zero means no change. Choose up to eight places in the bar above.'
    : 'This chart shows the share of phone pings at each distance from the home of the device. Choose up to eight places in the bar above. A place is a whole country or one district.';
  drawCompare(series, labels);
  drawCompareTable(series, labels);
  drawKpis();
  drawRhythm(series, labels);
  drawScatter();
  drawSimilar();
  drawSpread(maps);
  drawAnoms();
  drawHotspots();
  drawHeatmap();
  drawRankShift();
}
function lede() {
  $('introCountries').textContent = String(meta.n_countries);
  if (qualData) { const t = d3.sum(Object.values(qualData.countries), (c) => c.areas); $('introAreas').textContent = d3.format(',')(Math.round(t / 1000) * 1000); }
  const hi = ranked.slice().sort((a, b) => b.now[0] - a.now[0]);
  const avg = d3.mean(ranked, (r) => r.now[0]);
  $('lede').textContent = 'Across ' + ranked.length + ' countries with at least ' + MIN_AREAS + ' areas, ' + pct1(avg) + ' of pings came from people at home in the latest 7 days. Highest is ' + hi[0].name + ' at ' + pct1(hi[0].now[0]) + ', lowest ' + hi[hi.length - 1].name + ' at ' + pct1(hi[hi.length - 1].now[0]) + '.';
  $('through').textContent = 'Data from ' + fmtDY(utc(meta.first_date)) + ' to ' + fmtDY(utc(meta.last_date)) + ' (' + meta.n_dates + ' days). Last updated ' + (checkedAt || meta.checked_at).slice(0, 10) + '.';
  const w = worldSeries, end = +utc(meta.last_date);
  $('worldRing').append(ring([0, 1, 2, 3].map((b) => meanWin(w, b, end, 7)), 'var(--ink)', 78));
}
function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  const ok = (i) => i && names[i] && countries[i];
  let list = [];
  if (p.get('p')) list = p.get('p').split(',').map((t) => { const [iso, area] = t.split(':'); return { iso, area: area || '' }; }).filter((x) => ok(x.iso));
  else if (ok(p.get('a')) || ok(p.get('b'))) {
    if (ok(p.get('a'))) list.push({ iso: p.get('a'), area: p.get('aa') || '' });
    if (ok(p.get('b'))) list.push({ iso: p.get('b'), area: p.get('ba') || '' });
  }
  if (list.length === 1) list.push(list[0].iso === 'GBR' ? { iso: 'USA', area: '' } : { iso: 'GBR', area: '' });
  if (list.length) places.splice(0, places.length, ...list.slice(0, MAX_PLACES));
  if (['0', '1', '2', '3', '4'].includes(p.get('band'))) band = +p.get('band');
  view = p.get('view') === 'change' ? 'change' : 'level';
  tab = p.get('tab') === 'map' ? 'map' : 'dash';
}
async function init() {
  try {
    meta = await fetch('data/meta.json', { cache: 'no-cache' }).then((r) => r.json());
    ver = meta.checked_at; scale = meta.scale || 10000;
    checkedAt = await fetch('data/checked.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).then((j) => (j && j.checked_at) || '').catch(() => '');
    const [nm, cs] = await Promise.all([fetchJSON('data/country_names.json'), fetchJSON('data/countries.json')]);
    names = nm;
    loadEventsData(await fetchJSON('data/derived/events.json').catch(() => null));
    hotData = await fetchJSON('data/derived/hotspots.json').catch(() => null);
    qualData = await fetchJSON('data/derived/quality.json').catch(() => null);
    for (const iso of Object.keys(cs)) { countries[iso] = mkSeries(cs[iso].dates, cs[iso].v); nAreas[iso] = cs[iso].n || 0; if (cs[iso].m) countryMonths[iso] = cs[iso].m; }
  } catch (e) {
    $('lede').textContent = 'The data could not be loaded. ' + e.message;
    $('lede').className = 'lede fail';
    return;
  }
  try {
    readHash();
    computeStats();
    lede();
    setupMap();
    setTabUI();
    $('band').value = String(band); $('view').value = view; $('smooth').checked = smooth;
    $('band').onchange = (e) => { band = +e.target.value; update(); };
    $('view').onchange = (e) => { view = e.target.value; update(); };
    $('evt').checked = evOn; $('evt').onchange = (e) => { evOn = e.target.checked; update(); };
    $('smooth').onchange = (e) => { smooth = e.target.checked; update(); };
    $('addPlace').onclick = addPlace;
    $('anomOnly').onchange = drawAnoms;
    $('search').oninput = drawTable; $('hideSmall').onchange = drawTable;
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && editing >= 0) closeEditor(); });
    buildHotSelect();
    buildHeatSelect();
    buildSimSelect();
    drawTable();
    update();
    window.addEventListener('hashchange', () => { readHash(); $('band').value = String(band); $('view').value = view; closeEditor(); setTabUI(); update(); });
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
