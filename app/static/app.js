'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const RED = '#d63a26', BLUE = '#1f5fbf', BROWN = '#a8651a';
const LINES = ['#111111', '#2b7a78', '#7a5ea8'];
const METRICS = [['rev', '매출'], ['cogs', '매출원가'], ['gross', '매출총이익'], ['sga', '판관비'], ['op', '영업이익'], ['pretax', '세전이익'],
  ['net', '순이익'], ['margin', '영업이익률'], ['inv', '재고'], ['ocf', '영업현금'], ['price', '주가']];
const NAME = Object.fromEntries(METRICS);
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { } } };
const S = { list: [], code: null, rec: null, key: null, picks: ['op', 'price'], brief: null, briefFor: '' };

// ---------- 숫자 적는 법 ----------
const has = v => v !== null && v !== undefined && Number.isFinite(v);
const comma = n => n.toLocaleString('ko-KR');
function money(v) {
  if (!has(v)) return '없음';
  const a = Math.abs(v), s = v < 0 ? '-' : '';
  if (Math.round(a / 1e8) >= 10000) return s + (a / 1e12).toFixed(a >= 9.995e12 ? 1 : 2) + '조';
  if (a >= 1e8) return s + comma(Math.round(a / 1e8)) + '억';
  return a >= 1e6 ? s + comma(Math.round(a / 1e6)) + '백만' : a ? s + comma(Math.round(a)) : '0';
}
const signed = v => (v > 0 ? '+' : '') + money(v);
const pct = (v, d = 1) => has(v) ? (v * 100).toFixed(d) + '%' : '없음';
/** 작년과 비교. dir: 1 늘어남, -1 줄어듦, 0 그대로 */
function change(now, was) {
  if (!has(now) || !has(was)) return { dir: 0, text: '비교 불가', bad: true };
  const dir = Math.sign(now - was);
  if (was <= 0) {
    if (now > 0) return { dir: 1, text: '흑자전환', word: '흑자로 돌아섰' };
    if (was === 0) return { dir, text: '비교 불가', bad: true };
    return dir >= 0 ? { dir, text: '적자 축소', word: '적자가 줄었' } : { dir, text: '적자 확대', word: '적자가 커졌' };
  }
  if (now < 0) return { dir: -1, text: '적자전환', word: '적자로 돌아섰' };
  const r = now / was;
  if (r > 3) return { dir: 1, text: r.toFixed(1) + '배', times: r };
  const p = ((r - 1) * 100).toFixed(1);
  return Math.abs(+p) < 0.05 ? { dir: 0, text: '0.0%', rate: 0 } : { dir, text: (dir > 0 ? '+' : '') + p + '%', rate: r - 1 };
}
const cls = d => d > 0 ? 'up' : d < 0 ? 'down' : '';
const tri = (d, small) => d ? `<i class="tri${small ? ' s' : ''}${d < 0 ? ' d' : ''}"></i>` : '';
const josa = (w, a, b) => { const c = w.charCodeAt(w.length - 1) - 0xAC00; return c >= 0 && c < 11172 && c % 28 ? a : b; };
const yq = k => [+k.slice(0, 4), +k[5]];
const label = k => k.replace('Q', ' Q');
const step = (k, n) => { let [y, q] = yq(k), i = y * 4 + q - 1 + n; return Math.floor(i / 4) + 'Q' + (i % 4 + 1); };
const md = s => +s.slice(4, 6) + '/' + +s.slice(6, 8);
const day = s => new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)).getTime();
const quarterEnd = k => { const [y, q] = yq(k); return new Date(y, q * 3, 0).getTime(); };

function get(key, m) {
  const r = S.rec.quarters[key];
  if (!r) return null;
  if (m === 'gross') return r.split ? r.rev - r.cogs : null;
  if (m === 'margin') return has(r.op) && r.rev ? r.op / r.rev : null;
  return has(r[m]) ? r[m] : null;
}
const keys = () => Object.keys(S.rec.quarters).sort();

// ---------- 서버와 이야기 ----------
const SITE = 'site' in document.documentElement.dataset;                // 폰에서 보는 인터넷용 화면인지
async function api(path, body) {
  if (SITE) {                                                          // 서버가 미리 만들어 둔 파일을 읽는다
    const r = await fetch('data/' + path.replaceAll('/', '-') + '.json', { cache: 'no-cache' });
    if (path.startsWith('briefing')) {
      const b = r.ok ? await r.json() : null, q = S.rec?.quarters[S.key];
      return b && q && b.rcept === q.rcept ? { ...b, state: 'done' } : { state: 'none' };
    }
    if (!r.ok) throw new Error('숫자를 받지 못했어요.');
    const d = await r.json();
    return path.startsWith('company') ? { data: d, refreshing: false } : d;
  }
  const r = await fetch('/api/' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || '문제가 생겼어요.');
  return d;
}

// ---------- 왼쪽 띠 ----------
function drawList() {
  $('count').textContent = S.list.length;
  $('list').innerHTML = S.list.map(c => `<div class="item${c.code === S.code ? ' on' : ''}"><button type="button" data-code="${c.code}"${c.code === S.code ? ' aria-current="true"' : ''}><b>${esc(c.name)}</b><span>${c.code}</span></button><button type="button" class="del" data-del="${c.code}" title="목록에서 빼기" aria-label="${esc(c.name)} 목록에서 빼기">×</button></div>`).join('');
}
$('list').onclick = async e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.code) return openCompany(b.dataset.code);
  const c = S.list.find(x => x.code === b.dataset.del);
  if (!c || !confirm(c.name + '을(를) 관심 기업에서 뺄까요? 받아 둔 숫자는 data 폴더에 남아요.')) return;
  S.list = await api('companies', { remove: c.code });
  drawList();
  if (c.code === S.code) S.list[0] ? openCompany(S.list[0].code) : showEmpty('왼쪽의 "+ 기업 추가"로 관심 기업을 넣어 주세요.');
};
$('addBtn').onclick = () => { $('addBox').hidden = !$('addBox').hidden; if (!$('addBox').hidden) $('addInput').focus(); };
let typing;
$('addInput').oninput = () => {
  clearTimeout(typing);
  typing = setTimeout(async () => {
    const q = $('addInput').value.trim();
    if (!q) return void ($('addList').innerHTML = '');
    try {
      const hit = await api('search?q=' + encodeURIComponent(q));
      if (q !== $('addInput').value.trim()) return;
      $('addList').innerHTML = hit.map(h => `<button type="button" data-code="${h.code}">${esc(h.name)}<i>${h.code}</i></button>`).join('') || '<p>찾는 상장사가 없어요</p>';
    } catch (err) { $('addList').innerHTML = `<p>${esc(err.message)}</p>`; }
  }, 250);
};
$('addInput').onkeydown = e => { if (e.key === 'Escape') $('addBtn').click(); if (e.key === 'Enter') $('addList').querySelector('button')?.click(); };
$('addList').onclick = async e => {
  const b = e.target.closest('button');
  if (!b) return;
  S.list = await api('companies', { add: b.dataset.code });
  $('addInput').value = ''; $('addList').innerHTML = ''; $('addBox').hidden = true;
  openCompany(b.dataset.code);
};

// ---------- 회사 열기 ----------
function showEmpty(text) { $('main').hidden = true; $('empty').hidden = false; $('empty').textContent = text; $('stamp').textContent = ''; $('qs').innerHTML = ''; }
let turn = 0;
async function openCompany(code) {
  const my = ++turn;
  S.code = code; S.rec = null;
  closeDrawer(); drawList(); store.set('code', code);
  for (let n = 0; my === turn; n++) {
    let d;
    try { d = await api('company/' + code); } catch { if (my === turn && !S.rec) showEmpty(SITE ? '인터넷 연결을 확인해 주세요.' : '앱과 연결이 끊겼어요. 실행 파일을 다시 눌러 주세요.'); return; }
    if (my !== turn) return;
    if (d.data && (!S.rec || d.data.checked !== S.rec.checked)) {
      const before = S.rec && keys().at(-1);
      S.rec = d.data;
      const all = keys().slice(-8);
      if (!all.includes(S.key) || (before && before !== all.at(-1) && S.key === before)) S.key = all.at(-1);
      $('main').hidden = false; $('empty').hidden = true;
      draw(); loadBrief();
    }
    if (!d.data) showEmpty(d.refreshing ? 'DART에서 5년 치 실적을 받아오고 있어요. 30초쯤 걸려요.' : d.error || '실적을 받지 못했어요.');
    else if (d.error && !d.refreshing) $('stamp').textContent = d.error + ' 저장해 둔 숫자예요.';
    if (!d.refreshing) return;
    await new Promise(r => setTimeout(r, 1200));
  }
}
function draw() { drawTop(); drawCards(); drawPicks(); drawTrend(); drawIncome(); drawFall(); drawBrief(); }

function drawTop() {
  const r = S.rec, q = r.quarters[S.key], can = new Set(keys().slice(-8)), [y, n] = yq(S.key);
  $('basis').textContent = '분기 실적: ' + (r.fs === 'CFS' ? '연결기준' : '별도기준');
  const t = new Date(r.checked), d = q.rcept;
  $('stamp').textContent = (d ? `${+d.slice(4, 6)}월 ${+d.slice(6, 8)}일 공시 · ${{ 2: '반기보고서', 4: '사업보고서' }[n] || '분기보고서'} · ` : '') +
    (t.toDateString() === new Date().toDateString() ? '' : `${t.getMonth() + 1}/${t.getDate()} `) + `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')} 확인`;
  const years = [...new Set([...can].map(k => k.slice(0, 4)))].sort().reverse();
  $('year').innerHTML = years.map(v => `<option${+v === y ? ' selected' : ''}>${v}</option>`).join('');
  $('prevYear').textContent = y - 1;
  $('qs').innerHTML = [1, 2, 3, 4].map(i => `<button type="button" data-k="${y}Q${i}" ${can.has(y + 'Q' + i) ? '' : 'disabled title="볼 수 있는 실적이 없어요"'} class="${i === n ? 'on' : ''}" aria-pressed="${i === n}">Q${i}</button>`).join('');
}
function pickQuarter(k) { S.key = k; closeDrawer(); draw(); loadBrief(); }
$('qs').onclick = e => { const b = e.target.closest('button:enabled'); if (b) pickQuarter(b.dataset.k); };
$('year').onchange = e => {
  const can = keys().slice(-8).filter(k => k.startsWith(e.target.value)), same = e.target.value + S.key.slice(4);
  pickQuarter(can.includes(same) ? same : can.at(-1));
};

function drawCards() {
  const k = S.key, p = step(k, -4), rev = get(k, 'rev');
  $('coName').textContent = S.rec.name; $('coCode').textContent = S.rec.code;
  const no = S.rec.quarters[k].rcept;
  $('dartLink').hidden = !no; $('dartLink').href = 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=' + no;
  for (const m of ['rev', 'op', 'net']) {
    const v = get(k, m), w = get(p, m), c = change(v, w);
    const under = m === 'rev' ? '작년 ' + money(w) : `${NAME[m]}률 ${has(v) && rev ? pct(v / rev) : '없음'}`;
    $('k-' + m).innerHTML = `<div><small>${NAME[m]}</small><strong>${money(v)}</strong><small>${under}</small></div>
      <div class="chg"><small>작년 같은 분기보다</small><b class="${cls(c.dir)}">${c.bad ? '' : tri(c.dir)}${c.text}</b></div>`;
  }
}

// ---------- 트렌드 ----------
const colorOf = m => m === 'price' ? BROWN : LINES[S.picks.filter(x => x !== 'price').indexOf(m)];
function drawPicks() {
  $('picks').innerHTML = METRICS.map(([m, n]) => { const on = S.picks.includes(m); return `<button type="button" data-m="${m}" class="${on ? 'on' : ''}" aria-pressed="${on}"><i${on ? ` style="background:${colorOf(m)}"` : ''}></i>${n}</button>`; }).join('');
}
$('picks').onclick = e => {
  const b = e.target.closest('button');
  if (!b) return;
  const m = b.dataset.m;
  if (S.picks.includes(m)) { if (S.picks.length > 1) S.picks = S.picks.filter(x => x !== m); }
  else if (S.picks.length >= 3) return flash('지표는 세 개까지 겹쳐 볼 수 있어요.\n먼저 하나를 눌러 꺼 주세요.', e);
  else S.picks.push(m);
  drawPicks(); drawTrend();
};
function flash(text, e) { showTip(text, e.clientX - 200, e.clientY + 14); clearTimeout(flash.t); flash.t = setTimeout(hideTip, 2200); }
function showTip(text, x, y) { const t = $('tip'); t.textContent = text; t.hidden = false; t.style.left = Math.max(6, Math.min(x, innerWidth - t.offsetWidth - 8)) + 'px'; t.style.top = Math.min(y, innerHeight - t.offsetHeight - 8) + 'px'; }
const hideTip = () => { $('tip').hidden = true; };

const NICE = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
const nice = v => { if (!(v > 0)) return 1; const e = 10 ** Math.floor(Math.log10(v)); return NICE.find(n => n * e >= v * 0.9999) * e; };
function axisMoney(v, most) {
  if (!v) return '0';
  const a = Math.abs(v), s = v < 0 ? '-' : '', f = (x, u) => s + comma(+x.toFixed(2)) + u;
  return most >= 5e11 ? f(a / 1e12, '조') : a >= 1e8 ? f(a / 1e8, '억') : f(a / 1e6, '백만');
}
const axisPrice = v => !v ? '0' : v >= 1e4 ? comma(+(v / 1e4).toFixed(2)) + '만' : comma(Math.round(v));
const say = (m, v) => m === 'margin' ? pct(v) : money(v);
/** 0을 포함하는 눈금. 위로 up칸, 아래로 dn칸 */
function scale(vals) {
  const hi = Math.max(0, ...vals), lo = Math.min(0, ...vals);
  let s = nice((hi - lo) / 5 || 1);
  while (Math.ceil(hi / s - 1e-9) + Math.ceil(-lo / s - 1e-9) > 5) s = nice(s * 1.05);
  return { s, up: Math.ceil(hi / s - 1e-9), dn: Math.ceil(-lo / s - 1e-9) };
}
function drawTrend() {
  const box = $('trend'), W = box.clientWidth, H = box.clientHeight;
  const ks = keys().slice(-12), prices = S.rec.price, showP = S.picks.includes('price') && prices.length;
  const left = S.picks.filter(m => m !== 'price'), money1 = left.filter(m => m !== 'margin'), ratio = left.includes('margin');
  const leftSet = money1.length ? money1 : left;                       // 왼쪽 눈금을 쓰는 지표
  $('legend').innerHTML = [...left, ...(S.picks.includes('price') ? ['price'] : [])].map(m => {
    const last = prices.at(-1);
    return `<span><i style="background:${colorOf(m)}"></i>${NAME[m]} ` + (m !== 'price' ? `<b>${say(m, get(S.key, m))}</b>` : last ? `<b>${comma(last[1])}원</b> ${md(last[0])}` : S.rec.price_error || '없음') + '</span>';
  }).join('');
  if (W < 50 || H < 50) return;
  const pre = scale(leftSet.flatMap(m => ks.map(k => get(k, m))).filter(has).concat(0)), most = pre.s * Math.max(pre.up, pre.dn);
  const longest = leftSet[0] === 'margin' ? 5 : Math.max(...[-pre.dn, 1 - pre.dn, 2 - pre.dn, pre.up, pre.up - 1].map(i => axisMoney(i * pre.s, most).length));
  const x0 = Math.max(61, longest * 8.4 + 15), x1 = W - 48, top = 26, bot = H - 45, first = quarterEnd(ks[0]);
  const lastK = ks.at(-1), endT = Math.max(quarterEnd(lastK), showP ? day(prices.at(-1)[0]) : 0);
  // 분기 끝나는 날마다 같은 간격. 날짜는 그 사이를 비율로 나눈다
  const pos = t => { let k = ks[0], i = 0; while (i < 40 && t > quarterEnd(step(k, 1))) { k = step(k, 1); i++; } const a = quarterEnd(k); return i + (t - a) / (quarterEnd(step(k, 1)) - a); };
  const gap = (x1 - 8 - x0) / Math.max(ks.length - 1, pos(endT), 1), X = i => x0 + gap * i;
  const vals = leftSet.flatMap(m => ks.map(k => get(k, m))).filter(has);
  const sc = scale(vals.length ? vals : [0, 1]);
  const mv = ratio && money1.length ? scale(ks.map(k => get(k, 'margin')).filter(has)) : null;
  if (mv?.dn && !sc.dn) sc.dn = 1;
  if (mv?.up && !sc.up) sc.up = 1;
  if (showP && sc.up < 2) sc.up = 2;
  if (sc.up + sc.dn < 2) sc.up = 2;
  const n = sc.up + sc.dn, zero = top + (bot - top) * sc.up / n, unit = (bot - top) / n;
  const Y = v => zero - v / sc.s * unit;
  const inWin = showP ? prices.filter(p => day(p[0]) >= first) : [];
  const ps = showP ? nice(Math.max(...inWin.map(p => p[1])) / sc.up) : 0, PY = v => zero - v / ps * unit;
  const ms = mv ? mv.s * Math.max(mv.up / Math.max(sc.up, .5), mv.dn / Math.max(sc.dn, .5), .01) : 0;
  const YY = m => mv && m === 'margin' ? v => zero - v / ms * unit : Y;
  const o = [];
  for (let i = -sc.dn; i <= sc.up; i++) {
    const y = zero - i * unit;
    o.push(`<line x1="${x0 - 8}" x2="${x1}" y1="${y}" y2="${y}" stroke="${i ? '#ececea' : '#9a9a9a'}"/>`);
    if (left.length) o.push(`<text x="${x0 - 13}" y="${y + 4}" text-anchor="end" font-size="13" fill="#666">${leftSet[0] === 'margin' ? +(i * sc.s * 100).toFixed(1) + '%' : axisMoney(i * sc.s, sc.s * Math.max(sc.up, sc.dn))}</text>`);
    if (showP && i >= 0) o.push(`<text x="${W - 10}" y="${y + 4}" text-anchor="end" font-size="13" fill="${BROWN}">${axisPrice(i * ps)}</text>`);
  }
  ks.forEach((k, i) => {
    const [y, q] = yq(k);
    o.push(`<text x="${X(i)}" y="${bot + 21}" text-anchor="middle" font-size="${gap < 27 ? 9.5 : 13}" fill="#555">Q${q}</text>`);
    if (q === 1) o.push(`<text x="${X(i)}" y="${bot + 40}" text-anchor="middle" font-size="13" font-weight="700" fill="#111">${y}</text>`);
  });
  const path = (m, f) => { let d = '', pen = false; ks.forEach((k, i) => { const v = get(k, m); if (has(v)) { d += (pen ? 'L' : 'M') + X(i).toFixed(1) + ' ' + f(v).toFixed(1); pen = true; } else pen = false; }); return d; };
  const main = left[0];
  if (main) {                                                           // 첫 지표 아래를 옅게 칠한다
    let run = [];
    const fill = () => { if (run.length > 1) { const d = `M${run[0][0]} ${zero}` + run.map(p => `L${p[0]} ${p[1]}`).join('') + `L${run.at(-1)[0]} ${zero}Z`; o.push(`<path d="${d}" fill="#111" fill-opacity=".07" clip-path="url(#above)"/><path d="${d}" fill="${BLUE}" fill-opacity=".12" clip-path="url(#below)"/>`); } run = []; };
    ks.forEach((k, i) => { const v = get(k, main); has(v) ? run.push([X(i), YY(main)(v)]) : fill(); }); fill();
  }
  const ann = S.rec.announce[S.key], ki = ks.indexOf(S.key);
  if (ann) {
    const ax = X(pos(day(ann.date)));
    o.push(`<line x1="${ax}" x2="${ax}" y1="${top}" y2="${bot}" stroke="#8a8a8a" stroke-dasharray="2.5 3"/>`);
  }
  if (inWin.length) {
    o.push(`<path d="M${inWin.map(p => X(pos(day(p[0]))).toFixed(1) + ' ' + PY(p[1]).toFixed(1)).join('L')}" fill="none" stroke="${BROWN}" stroke-width="1.7" stroke-linejoin="round"/>`);
    const e = inWin.at(-1); o.push(`<circle cx="${X(pos(day(e[0])))}" cy="${PY(e[1])}" r="3.5" fill="${BROWN}"/>`);
  }
  [...left].reverse().forEach(m => {
    const f = YY(m), c = colorOf(m);
    o.push(`<path d="${path(m, f)}" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round"/>`);
    ks.forEach((k, i) => { const v = get(k, m); if (has(v)) o.push(`<circle cx="${X(i)}" cy="${f(v)}" r="3" fill="${c}"/>`); });
  });
  const at = [];
  if (main) {
    const f = YY(main);
    const mark = (i, kind) => {
      if (i < 0) return;
      const v = get(ks[i], main); if (!has(v)) return;
      const x = X(i), y = f(v), nb = [i - 1, i + 1].map(j => ks[j] && get(ks[j], main)).filter(has).map(f);
      const peak = nb.length && nb.every(b => b >= y - 2), low = nb.length && nb.every(b => b <= y + 2);
      let above = kind === 'was' ? !low || peak : peak && !(nb.length === 1 && nb[0] < y);
      if (kind === 'now' && !peak && !low) above = false;
      if (y + (gap < 27 ? 24 : 16) > bot) above = true; if (y - 20 < top - 14) above = false;
      let ty = y + (above ? -12 : 22);
      if (at.some(a => Math.abs(a[0] - x) < 90 && Math.abs(a[1] - ty) < 16)) ty = above && y + 24 > bot ? y - 28 : y + (above ? 22 : -12);
      at.push([x, ty]);
      const txt = (kind === 'was' ? '작년 ' : '') + say(main, v), half = txt.length * 4.4;
      const tx = Math.max(x0 + half - 6, Math.min(x, x1 - half + 6));
      o.push(`<circle cx="${x}" cy="${y}" r="5" fill="${kind === 'was' ? '#fff' : colorOf(main)}" stroke="${colorOf(main)}" stroke-width="2"/>`);
      o.push(`<text x="${tx}" y="${ty}" text-anchor="middle" font-size="${kind === 'was' ? 13 : 14}" font-weight="${kind === 'was' ? 600 : 700}" fill="${kind === 'was' ? '#444' : '#111'}" ${HALO}>${txt}</text>`);
    };
    mark(ks.indexOf(step(S.key, -4)), 'was'); mark(ki, 'now');
  }
  if (ann) {                                                            // 선과 글자를 가장 덜 가리는 자리에 발표일을 적는다
    const ax = X(pos(day(ann.date))), t = (ann.sep ? '별도 실적 발표 ' : '실적 발표 ') + md(ann.date), w = t.length * 7.9;
    const dots = [], seg = p => p.forEach((a, i) => { const b = p[i + 1]; if (b) for (let j = 0; j <= 8; j++) dots.push([a[0] + (b[0] - a[0]) * j / 8, a[1] + (b[1] - a[1]) * j / 8]); });
    left.forEach(m => seg(ks.map((k, i) => [X(i), get(k, m)]).filter(p => has(p[1])).map(p => [p[0], YY(m)(p[1])])));
    seg(inWin.map(p => [X(pos(day(p[0]))), PY(p[1])]));
    const spots = [bot - 7, top + 11, zero - 7, zero + 17].flatMap(y => [[ax - 6 - w, y], [ax + 6, y]]).filter(p => p[0] > x0 - 4 && p[0] + w < x1 + 4 && p[1] < bot);
    const cost = ([x, y]) => dots.filter(d => d[0] > x - 3 && d[0] < x + w + 3 && d[1] > y - 15 && d[1] < y + 6).length + 50 * at.filter(a => Math.abs(a[1] - y) < 18 && a[0] + 48 > x && a[0] - 48 < x + w).length;
    const best = spots.sort((a, b) => cost(a) - cost(b))[0];
    if (best && cost(best) < 50) o.push(`<text x="${best[0] < ax ? ax - 6 : ax + 6}" y="${best[1]}" text-anchor="${best[0] < ax ? 'end' : 'start'}" font-size="13" fill="#555" ${HALO}>${t}</text>`);
  }
  box.innerHTML = `<svg width="${W}" height="${H}" role="img" aria-label="최근 12개 분기 선 그래프"><defs><clipPath id="above"><rect width="${W}" height="${zero}"/></clipPath><clipPath id="below"><rect y="${zero}" width="${W}" height="${H}"/></clipPath></defs>${o.join('')}</svg>`;
  box.onmousemove = e => {
    const i = Math.round((e.clientX - box.getBoundingClientRect().left - x0) / gap);
    if (!ks[i]) return hideTip();
    const p = showP && prices.filter(v => day(v[0]) <= quarterEnd(ks[i])).at(-1);
    showTip([label(ks[i]), ...left.map(m => `${NAME[m]} ${say(m, get(ks[i], m))}`), ...(p ? [`분기 말 주가 ${comma(p[1])}원`] : [])].join('\n'), e.clientX + 14, e.clientY + 14);
  };
  box.onmouseleave = hideTip;
}
const HALO = 'stroke="#fff" stroke-width="4" stroke-linejoin="round" paint-order="stroke"';

// ---------- 손익계산서 ----------
const MEAN = {
  rev: '물건과 서비스를 팔아 번 돈 전부', cogs: '판 물건을 만들거나 사 오는 데 든 돈', gross: '매출 - 매출원가', sga: '판매비와 관리비. 광고, 물류, 인건비, 연구비처럼 팔고 운영하는 데 든 돈',
  cost: '매출 - 영업이익. 장사하는 데 든 돈 전부', op: '본업으로 번 돈', other: '세전이익 - 영업이익. 이자, 환율, 투자처럼 본업 밖에서 생긴 돈', pretax: '세금을 내기 전 이익',
  tax: '세전이익 - 순이익. 법인세이고, 그만둔 사업(중단영업)의 손익이 있으면 함께 들어 있어요', net: '세금까지 다 내고 남은 돈'
};
function drawIncome() {
  const k = S.key, p = step(k, -4), a = S.rec.quarters[k], b = S.rec.quarters[p] || {};
  const split = a.split && (b.split || !has(b.op)), sub = (r, x, y) => has(r[x]) && has(r[y]) ? r[x] - r[y] : null;
  const rows = [['매출', 'rev', r => r.rev, 1],
    ...(split ? [['매출원가', 'cogs', r => r.cogs], ['매출총이익', 'gross', r => sub(r, 'rev', 'cogs'), 1], ['판관비', 'sga', r => r.sga]] : [['영업비용', 'cost', r => sub(r, 'rev', 'op')]]),
    ['영업이익', 'op', r => r.op, 1], ['영업외손익', 'other', r => sub(r, 'pretax', 'op')], ['세전이익', 'pretax', r => r.pretax, 1],
    ['법인세 등', 'tax', r => sub(r, 'pretax', 'net')], ['순이익', 'net', r => r.net, 1]];
  const body = rows.map(([n, id, f, sum]) => {
    const v = f(a), w = f(b), c = change(v, w), d = has(v) && has(w) ? v - w : null;
    const plain = !sum && !has(c.rate) && !c.times, t = v => has(v) ? money(v) : '';
    return `<tr class="${sum ? 'sum' : ''}${id === 'op' ? ' key' : ''}"><td data-tip="${esc(MEAN[id])}">${n}</td><td>${t(v)}</td><td class="p">${has(v) && a.rev ? pct(v / a.rev) : ''}</td><td>${t(w)}</td><td class="p">${has(w) && b.rev ? pct(w / b.rev) : ''}</td><td>${has(d) ? money(d) : ''}</td><td class="${sum ? cls(c.dir) : ''}">${c.bad || plain ? '—' : c.text}</td></tr>`;
  }).join('');
  const notes = [];
  if (!split) notes.push(a.split ? `${label(p)}: ${b.why || ''}` : `${label(k)}: ${a.why || ''}`);
  for (const [q, r] of [[k, a], [p, b]]) {
    for (const w of r.warn || []) notes.push(`${label(q)}: ${w}`);
    for (const [m, h] of Object.entries(r.how || {})) if (h === '누적' || h === '연간') { notes.push(`${label(q)} ${NAME[m] || ''}: 석 달치가 없어 ${h} 숫자예요.`); break; }
  }
  if (S.rec.notes.length && k < '2026') notes.push(...S.rec.notes.filter(n => n.includes('기타영업수익')));
  $('income').innerHTML = `<table><thead><tr><th>항목</th><th>당기<small>${label(k)}</small></th><th>비중</th><th>전기<small>${label(p)}</small></th><th>비중</th><th>증감</th><th>증감률</th></tr></thead><tbody>${body}</tbody></table>` +
    (notes.length ? `<div class="note">※ ${[...new Set(notes)].map(esc).join(' ')}</div>` : '');
}
$('income').onmousemove = e => { const t = e.target.closest('[data-tip]'); t ? showTip(t.dataset.tip, e.clientX + 14, e.clientY + 16) : hideTip(); };
$('income').onmouseleave = hideTip;

// ---------- 폭포 차트 ----------
function bridge() {
  const k = S.key, p = step(k, -4), a = S.rec.quarters[k], b = S.rec.quarters[p];
  if (!b || ![a.rev, a.op, b.rev, b.op].every(has) || !a.rev || !b.rev) return { why: (!b || !has(b.op) || !has(b.rev) ? `${label(p)}: ${b?.why || '작년 숫자가 없어요.'}` : `${label(k)}: ${a.why || '숫자가 없어요.'}`) };
  const split = a.split && b.split, m0 = b.op / b.rev;
  const part = (name, x, y) => ({ name, r0: y / b.rev, r1: x / a.rev, v: (y / b.rev - x / a.rev) * a.rev });
  return { k, p, a, b, split, m0, m1: a.op / a.rev, note: split ? '' : (a.split ? b.why : a.why),
    parts: [{ name: '판매 규모', v: (a.rev - b.rev) * m0 }, ...(split ? [part('원가율', a.cogs, b.cogs), part('판관비율', a.sga, b.sga)] : [part('영업비용률', a.rev - a.op, b.rev - b.op)])] };
}
function drawFall() {
  const g = bridge();
  $('calcBtn').hidden = !!g.why; $('fallSub').textContent = `영업이익이 달라진 이유 · ${label(step(S.key, -4))} → ${label(S.key)}`;
  if (g.why) { $('fallText').innerHTML = `<p class="wait">작년과 비교할 숫자가 없어서 그리지 않았어요.<br>${esc(g.why)}</p>`; $('fall').innerHTML = ''; return; }
  const { a, b, parts } = g, tot = a.op - b.op;
  const col = v => `<b class="${cls(v)}">${money(Math.abs(v))}</b>`;
  const clause = (x, i) => {
    const up = i ? x.r1 > x.r0 : a.rev > b.rev;
    const head = i === 0 ? `매출이 ${up ? '늘' : '줄'}${g.m0 < 0 ? (up ? '었는데 작년에 팔수록 손해여서' : '었는데 작년에 팔수록 손해였기에') : '어'}`
      : `${i === 1 && x.name !== '판관비율' ? '매출에서 ' : ''}${{ '원가율': '원가가 차지하는 비중이', '판관비율': '판관비 비중이', '영업비용률': '영업비용이 차지하는 비중이' }[x.name]} ${up ? '커져' : '줄어'}`;
    return { head, v: x.v };
  };
  const cs = parts.map(clause);
  let text = '';
  cs.forEach((c, i) => {
    const same = cs[i + 1] && Math.sign(cs[i + 1].v) === Math.sign(c.v), last = i === cs.length - 1, amt = money(Math.abs(c.v));
    text += `${c.head} ${col(c.v)}` + (same ? ', ' : `${josa(amt, '이', '가')} ${c.v >= 0 ? '더해졌' : '줄었'}${last ? '어요. ' : '고, '}`);
  });
  text += `그래서 영업이익은 ${col(tot)} ${tot >= 0 ? '늘었어요.' : '줄었어요.'}`;
  $('fallText').innerHTML = `<div class="rate">영업이익률<strong>${pct(g.m0)} → ${pct(g.m1)}</strong><span class="key"><i style="background:#e6402b"></i>이익을 늘림<i style="background:${BLUE}"></i>이익을 줄임</span></div><p>${text}</p>` + (g.note ? `<div class="note">※ ${esc(g.note)}</div>` : '');
  const box = $('fall'), W = box.clientWidth, H = box.clientHeight;
  if (W < 50 || H < 60) return void (box.innerHTML = '');
  const n = parts.length + 2, cw = W / n, bw = Math.min(40, cw * .5), cx = i => cw * (i + .5);
  let at = b.op; const bars = [{ name: label(g.p), from: 0, to: b.op, end: 1 }];
  for (const x of parts) { bars.push({ name: x.name, from: at, to: at + x.v, v: x.v }); at += x.v; }
  bars.push({ name: label(g.k), from: 0, to: a.op, end: 1 });
  const hi = Math.max(0, ...bars.flatMap(x => [x.from, x.to])), lo = Math.min(0, ...bars.flatMap(x => [x.from, x.to]));
  const top = 62, bot = H - 30 - (lo < 0 ? 18 : 0), Y = v => top + (hi - v) / ((hi - lo) || 1) * (bot - top), o = [];
  bars.forEach((x, i) => { if (i < n - 1) o.push(`<line x1="${cx(i) + bw / 2}" x2="${cx(i + 1) - bw / 2}" y1="${Y(x.to)}" y2="${Y(x.to)}" stroke="#c9c9c6"/>`); });
  bars.forEach((x, i) => {
    const y = Math.min(Y(x.from), Y(x.to)), h = Math.max(1.5, Math.abs(Y(x.from) - Y(x.to)));
    o.push(`<rect x="${cx(i) - bw / 2}" y="${y}" width="${bw}" height="${h}" fill="${x.end ? '#141414' : x.v >= 0 ? '#e6402b' : BLUE}"/>`);
    const below = x.end && x.to < 0;
    o.push(`<text x="${cx(i)}" y="${below ? y + h + 16 : y - 9}" text-anchor="middle" font-size="14" font-weight="700" fill="#111" ${HALO}>${x.end ? money(x.to) : signed(x.v)}</text>`);
    o.push(`<text x="${cx(i)}" y="${H - 5}" text-anchor="middle" font-size="13" fill="#444">${x.name}</text>`);
  });
  o.push(`<line x1="0" x2="${W}" y1="${Y(0)}" y2="${Y(0)}" stroke="#9a9a9a"/>`);
  const l = cx(1) - (parts.length > 1 ? bw / 2 : bw), r = cx(n - 2) + (parts.length > 1 ? bw / 2 : bw);
  o.push(`<path d="M${l} 32V26H${r}V32" fill="none" stroke="#666" stroke-width="1.2"/><text x="${(l + r) / 2}" y="15" text-anchor="middle" font-size="13" fill="#555">${tot >= 0 ? '늘어난' : '줄어든'} 영업이익 <tspan font-weight="700" fill="${tot >= 0 ? RED : BLUE}">${signed(tot)}</tspan></text>`);
  box.innerHTML = `<svg width="${W}" height="${H}" role="img" aria-label="영업이익이 달라진 이유 폭포 차트">${o.join('')}</svg>`;
}
let backTo;
function closeDrawer() { if ($('drawer').hidden) return; $('drawer').hidden = $('shade').hidden = true; backTo?.focus(); }
$('shade').onclick = closeDrawer;
addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });
$('calcBtn').onclick = () => {
  const g = bridge(); if (g.why) return;
  const { a, b, parts } = g, p2 = v => pct(v, 2), par = v => v < 0 ? `(${money(v)})` : money(v), sum = parts.reduce((s, x) => s + x.v, 0);
  const item = (t, v, how, eq) => `<h4><span>${t}</span><span class="${cls(v)}">${signed(v)}</span></h4><p>${how}</p><div class="eq">${eq}</div>`;
  const low = (nm, x) => item(nm, x.v, `매출에서 ${{ '원가율': '매출원가가', '판관비율': '판관비가', '영업비용률': '영업비용이' }[nm]} 차지하는 비율이 달라진 만큼에 올해 매출을 곱해요. 비율이 내려가면 이익이 늘어난 거예요.`,
    `작년 ${p2(x.r0)} → 올해 ${p2(x.r1)}<br>(${p2(x.r0)} - ${p2(x.r1)}) × ${money(a.rev)} = <b>${signed(x.v)}</b>`);
  $('drawer').innerHTML = `<h3>계산 과정<button class="btn" type="button" id="shut">닫기</button></h3><p>${esc(S.rec.name)} · ${label(g.p)} → ${label(g.k)}. DART 숫자로 앱이 직접 계산했어요.</p>` +
    (g.note ? `<p class="note">※ ${esc(g.note)}</p>` : '') +
    item('판매 규모', parts[0].v, '매출이 달라진 만큼에 작년 영업이익률을 곱해요. 작년만큼만 남겼다면 이익이 얼마나 달라졌을지예요.',
      `작년 영업이익률 = ${money(b.op)} ÷ ${money(b.rev)} = ${p2(g.m0)}<br>(${money(a.rev)} - ${money(b.rev)}) × ${g.m0 < 0 ? `(${p2(g.m0)})` : p2(g.m0)} = <b>${signed(parts[0].v)}</b>`) +
    parts.slice(1).map(x => low(x.name, x)).join('') +
    `<h4><span>모두 더하면</span><span class="${cls(sum)}">${signed(sum)}</span></h4><div class="eq">${parts.map(x => par(x.v)).join(' + ')} = <b>${signed(sum)}</b><br>실제로 달라진 영업이익: ${money(a.op)} - ${par(b.op)} = <b>${signed(a.op - b.op)}</b><br>${Math.abs(sum - (a.op - b.op)) < Math.max(1e7, Math.abs(a.rev) * 6e-4) ? '두 값이 맞아요.' : '두 값이 달라요. 숫자를 확인해 주세요.'}</div><p class="note">화면에는 반올림해서 적기 때문에 끝자리가 1 정도 다를 수 있어요.</p>`;
  backTo = $('calcBtn'); $('drawer').hidden = $('shade').hidden = false; $('shut').onclick = closeDrawer; $('shut').focus();
};

// ---------- 실적 브리핑 ----------
function lead() {
  const k = S.key, p = step(k, -4), C = Object.fromEntries(['rev', 'op', 'net'].map(m => [m, change(get(k, m), get(p, m))]));
  const big = c => `<b class="${cls(c.dir)}">${c.times ? c.text : c.rate !== undefined ? Math.abs(c.rate * 100).toFixed(1) + '%' : ''}</b>`;
  const verb = (c, e) => c.bad ? `비교할 숫자가 없${e === '고' ? '고' : '어요'}` : c.word ? `<b class="${cls(c.dir)}">${c.word}${e === '고' ? '고' : '어요'}</b>`
    : c.dir === 0 ? `그대로${e === '고' ? '이고' : '예요'}` : `${big(c)}${c.times ? '로' : ''} ${c.dir > 0 ? '늘었' : '줄었'}${e === '고' ? '고' : '어요'}`;
  const { rev, op, net } = C;
  if (rev.bad && op.bad) return `매출과 영업이익은 비교할 작년 숫자가 없어요. 순이익은 ${net.bad ? '' : '작년 같은 분기보다 '}${verb(net, '요')}.`;
  const more = !op.word && !rev.word && !op.bad && !rev.bad && op.dir === rev.dir && op.dir && (op.times || Math.abs(op.rate)) > (rev.times || Math.abs(rev.rate)) * 1.2 ? '그보다 더 크게 ' : '';
  const against = rev.dir && op.dir && rev.dir !== op.dir;
  const joined = against ? verb(rev, '고').replace(/고(<\/b>)?$/, '지만$1') : verb(rev, '고');
  const flip = op.dir && net.dir && op.dir !== net.dir;
  return `작년 같은 분기보다 매출은 ${joined}, 영업이익은 ${more}${verb(op, '요')}. ${flip ? '하지만 순이익은' : op.dir === net.dir && net.dir ? '순이익도' : '순이익은'} ${verb(net, '요')}.`;
}
function before() {
  const k = S.key, p = step(k, -1), f = m => {
    const v = get(k, m), w = get(p, m), c = change(v, w);
    if (c.bad) return `${NAME[m]} 비교 불가`;
    if (c.rate !== undefined && Math.abs(c.rate) < .01) return `${NAME[m]} <b>거의 그대로</b>`;
    return `${NAME[m]} ${tri(c.dir, 1)}<b class="${cls(c.dir)}">${c.text}</b>`;
  };
  return `${yq(p)[1]}분기보다 ${f('rev')} · ${f('op')}`;
}
const link = i => /^https?:\/\//.test(i.url) ? `<a class="src" href="${esc(i.url)}" target="_blank" rel="noopener noreferrer">${esc(i.media)} ${+i.date.slice(5, 7)}/${+i.date.slice(8, 10)}</a>` : '';
function drawBrief() {
  const b = S.briefFor === S.code + S.key ? S.brief : null, btn = t => `<button class="btn" type="button" id="find">${t}</button>`;
  let why = '', next = '';
  if (!b) why = '<span class="wait">저장해 둔 브리핑을 확인하고 있어요.</span>';
  else if (b.state === 'running') { const m = Math.max(0, Math.round((Date.now() - new Date(b.started)) / 1000)); why = `<span class="wait">뉴스에서 이유를 찾고 원문을 확인하고 있어요. 1~3분 걸려요. (${m}초 지남)</span>`; }
  else if (b.state === 'error') why = `<span class="wait">${esc(b.message)}</span> ${btn('다시 찾기')}`;
  else if (b.state === 'none' && SITE) why = '<span class="wait">아직 만들어 둔 브리핑이 없어요. PC에서 이 분기를 열어 이유를 찾으면 여기에도 나와요.</span>';
  else if (b.state === 'none') why = `<span class="wait">지난 분기는 단추를 누르면 찾아요.</span> ${btn('이유 찾기')}`;
  else {
    why = b.reasons.map(i => `<div class="why">${tri(i.direction === 'up' ? 1 : -1, 1)}<div>${esc(i.text.replace(/\.$/, ""))}${link(i)}</div></div>`).join('') || `<span class="wait">원문과 맞는 이유를 찾지 못했어요.</span> ${btn('다시 찾기')}`;
    next = b.next ? esc(b.next.text.replace(/\.$/, "")) + link(b.next) : b.reasons.length ? '<span class="wait">원문으로 확인된 내용이 없어 비워 뒀어요.</span>' : '';
  }
  $('brief').innerHTML = `<div class="lead">${lead()}</div><div class="bl"><span>이유</span><div>${why}</div></div><div class="bl"><span>직전 분기</span><div>${before()}</div></div>${next ? `<div class="bl"><span>다음에</span><div>${next}</div></div>` : ''}`;
  $('brief').classList.remove('tight');
  if ($('brief').scrollHeight > $('brief').clientHeight) $('brief').classList.add('tight');
  if (SITE && $('find')) $('find').remove();
  if ($('find')) $('find').onclick = () => loadBrief(true);
}
let briefTurn = 0;
async function loadBrief(start) {
  const my = ++briefTurn, id = S.code + S.key, path = `briefing/${S.code}/${S.key}`;
  if (S.briefFor !== id) { S.brief = null; S.briefFor = id; drawBrief(); }
  while (my === briefTurn) {
    let b;
    try { b = await api(path, start ? {} : undefined); } catch (e) { b = { state: 'error', message: '앱과 연결이 끊겼어요.' }; }
    if (my !== briefTurn) return;
    start = false; S.brief = b; drawBrief();
    if (b.state !== 'running') return;
    await new Promise(r => setTimeout(r, 3000));
  }
}

// ---------- 켜고 끄기 ----------
let line;
const connect = () => { line?.close(); line = new EventSource('/api/alive'); };
if (SITE) navigator.serviceWorker?.register('sw.js').catch(() => { });
else {
  connect();
  addEventListener('pagehide', () => { navigator.sendBeacon('/api/bye'); line.close(); });
  addEventListener('pageshow', e => { if (e.persisted) connect(); });
  const phone = async () => {
    try {
      const s = await api('sync');
      $('sync').textContent = !s.on ? '' : s.error ? '폰에 올리지 못했어요. 인터넷과 GitHub 로그인을 확인해 주세요.' : s.time ? `폰에 올림 ${+s.time.slice(5, 7)}/${+s.time.slice(8, 10)} ${s.time.slice(11, 16)}` : '폰과 연결됨';
    } catch { }
  };
  phone(); setInterval(phone, 30000);
}
let sizing;
addEventListener('resize', () => { clearTimeout(sizing); sizing = setTimeout(() => { if (S.rec) { drawTrend(); drawFall(); } }, 80); });
document.addEventListener('visibilitychange', () => {                    // 오래 켜 둔 화면으로 돌아오면 새 보고서를 확인
  if (!document.hidden && S.rec && Date.now() - new Date(S.rec.checked) > 3600e3) openCompany(S.code);
});
(async () => {
  try { S.list = await api('companies'); } catch { return showEmpty(SITE ? '인터넷 연결을 확인해 주세요.' : '앱과 연결하지 못했어요. 실행 파일을 다시 눌러 주세요.'); }
  await document.fonts.ready;
  const c = S.list.find(x => x.code === store.get('code')) || S.list[0];
  c ? openCompany(c.code) : showEmpty('왼쪽의 "+ 기업 추가"로 관심 기업을 넣어 주세요.');
})();
