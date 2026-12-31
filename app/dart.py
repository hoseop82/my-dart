# -*- coding: utf-8 -*-
"""DART 실적과 네이버 주가를 받아 data 폴더에 저장하는 부분."""
import csv, datetime as dt, io, json, os, re, threading, time, zipfile
import urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data')
CACHE = os.path.join(DATA, 'cache')
QUARTERS = 20
REPRT = {1: '11013', 2: '11012', 3: '11014', 4: '11011'}
REPRT_NAME = {1: '분기보고서', 2: '반기보고서', 3: '분기보고서', 4: '사업보고서'}
DEFAULT = [('066570', 'LG전자'), ('005930', '삼성전자'), ('000660', 'SK하이닉스'), ('011170', '롯데케미칼'),
           ('051910', 'LG화학'), ('011790', 'SKC'), ('003490', '대한항공')]
LABEL = {'rev': '매출', 'cogs': '매출원가', 'sga': '판관비', 'op': '영업이익', 'pretax': '세전이익', 'net': '순이익',
         'inv': '재고', 'ocf': '영업현금'}
MAIN = ['rev', 'cogs', 'sga', 'op', 'pretax', 'net']
FLOW = MAIN + ['tax', 'disc', 'opex']

# 표준 계정 이름표(account_id)를 먼저 보고, 없으면 한글 이름으로 찾는다.
ACC = {
    'rev': (['ifrs-full_Revenue', 'ifrs_Revenue'], r'^(매출|매출액|수익\(매출액\)|영업수익|매출및지분법손익)$'),
    'cogs': (['ifrs-full_CostOfSales', 'ifrs_CostOfSales'], r'^매출원가$'),
    'sga': (['dart_TotalSellingGeneralAdministrativeExpenses', 'ifrs-full_SellingGeneralAndAdministrativeExpense'],
            r'^(판매비와관리비|판매비및관리비|판매관리비|판매비와일반관리비)$'),
    'oth': (['dart_OtherOperatingIncome'], r'^기타영업수익$'),
    'opex': (['dart_OperatingExpenses', 'ifrs-full_OperatingExpense'], r'^영업비용$'),
    'op': (['dart_OperatingIncomeLoss', 'ifrs-full_ProfitLossFromOperatingActivities'], r'^영업(이익|손실|손익|이익\(손실\)|손실\(이익\))$'),
    'pretax': (['ifrs-full_ProfitLossBeforeTax', 'ifrs_ProfitLossBeforeTax'],
               r'^법인세(비용)?차감전(계속영업)?(순)?(이익|손실|손익)(\(손실\))?$'),
    'tax': (['ifrs-full_IncomeTaxExpenseContinuingOperations', 'ifrs_IncomeTaxExpenseContinuingOperations'], r'^법인세(비용|수익)'),
    'net': (['ifrs-full_ProfitLoss', 'ifrs_ProfitLoss'], r'^(당기|분기|반기|연결당기|연결분기|연결반기)순(이익|손실|손익)(\(손실\))?$'),
    'disc': (['ifrs-full_ProfitLossFromDiscontinuedOperations'], r'^(세후)?중단영업(분기|반기|당기)?(순)?(이익|손실|손익)(\(손실\))?$'),
    'inv': (['ifrs-full_Inventories', 'ifrs_Inventories'], r'^재고자산$'),
    'ocf': (['ifrs-full_CashFlowsFromUsedInOperatingActivities', 'ifrs_CashFlowsFromUsedInOperatingActivities'],
            r'^영업활동(으로인한|으로부터의)?(순)?현금흐름$'),
}


class DartError(Exception):
    pass


def api_key():
    if os.environ.get('DART_API_KEY', '').strip():       # 인터넷 서버에서는 비밀 보관함에서 받는다
        return os.environ['DART_API_KEY'].strip()
    try:
        with open(os.path.join(ROOT, '.env'), encoding='utf-8-sig') as f:
            for line in f:
                if line.strip().startswith('DART_API_KEY='):
                    k = line.split('=', 1)[1].strip().strip('"\'')
                    if k:
                        return k
    except OSError:
        pass
    raise DartError('.env 파일에서 DART_API_KEY를 찾지 못했어요.')


_gate = threading.Semaphore(6)


def _get(url, headers=None, timeout=30):
    req = urllib.request.Request(url, headers=headers or {'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def dart_raw(endpoint, **params):
    params['crtfc_key'] = api_key()
    url = 'https://opendart.fss.or.kr/api/%s?%s' % (endpoint, urllib.parse.urlencode(params))
    for n in range(3):
        try:
            with _gate:
                return _get(url)
        except Exception as e:
            kind = type(e).__name__      # 주소에 인증키가 들어 있어서 오류 원문은 남기지 않는다
            time.sleep(1 + n)
    raise DartError('DART에 연결하지 못했어요 (%s).' % kind)


def dart_json(endpoint, **params):
    try:
        d = json.loads(dart_raw(endpoint, **params))
    except ValueError:
        raise DartError('DART가 알 수 없는 답을 보냈어요.')
    if d.get('status') == '013':          # 자료 없음
        return None
    if d.get('status') != '000':
        raise DartError('DART 응답: %s' % d.get('message', d.get('status')))
    return d


# ---------- 파일 ----------
def write_text(path, text, encoding='utf-8'):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = '%s.%d.tmp' % (path, threading.get_ident())
    with open(tmp, 'w', encoding=encoding, newline='') as f:
        f.write(text)
    for n in range(6):                    # 엑셀 등이 열어 두면 잠깐 기다렸다가 다시
        try:
            os.replace(tmp, path)
            return True
        except PermissionError:
            time.sleep(0.3)
    os.remove(tmp)
    return False


def save_json(path, obj):
    return write_text(path, json.dumps(obj, ensure_ascii=False, indent=1))


def load_json(path, default=None):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def save_csv(path, head, rows):
    b = io.StringIO()
    w = csv.writer(b)
    w.writerow(head)
    w.writerows(rows)
    return write_text(path, b.getvalue(), 'utf-8-sig')


# ---------- 기업 목록 ----------
_list_lock = threading.Lock()


def corp_table():
    """상장사 전체의 이름, 종목코드, DART 고유번호."""
    path = os.path.join(CACHE, 'corp_codes.json')
    if os.path.exists(path) and time.time() - os.path.getmtime(path) < 30 * 86400:
        t = load_json(path)
        if t:
            return t
    try:
        xml = zipfile.ZipFile(io.BytesIO(dart_raw('corpCode.xml'))).read('CORPCODE.xml').decode('utf-8')
    except zipfile.BadZipFile:
        raise DartError('기업 목록을 받지 못했어요. 인증키를 확인해 주세요.')
    out = {}
    for m in re.finditer(r'<list>(.*?)</list>', xml, re.S):
        s = re.search(r'<stock_code>\s*([0-9A-Z]{6})\s*<', m[1])
        if s:
            name = re.search(r'<corp_name>(.*?)</corp_name>', m[1], re.S)[1].strip().replace('&amp;', '&')
            out[s[1]] = [re.search(r'<corp_code>(\d+)', m[1])[1], name]
    save_json(path, out)
    return out


def companies():
    path = os.path.join(DATA, 'companies.json')
    with _list_lock:
        c = load_json(path)
        if c is None:
            c = [{'code': a, 'name': b} for a, b in DEFAULT]
            save_json(path, c)
        return c


def edit_companies(add=None, remove=None):
    lst = companies()
    if add:
        t = corp_table()
        if add not in t:
            raise DartError('상장사 목록에 없는 종목코드예요.')
        if not any(c['code'] == add for c in lst):
            lst = lst + [{'code': add, 'name': t[add][1]}]
    if remove:
        lst = [c for c in lst if c['code'] != remove]
    with _list_lock:
        save_json(os.path.join(DATA, 'companies.json'), lst)
    return lst


def search_corp(q):
    q = q.strip().upper()
    if not q:
        return []
    hit = [(c, v[1]) for c, v in corp_table().items() if q in v[1].upper() or c.startswith(q)]
    hit.sort(key=lambda x: (x[1].upper() != q, not x[1].upper().startswith(q), len(x[1])))
    return [{'code': c, 'name': n} for c, n in hit[:8]]


# ---------- 재무제표 ----------
def num(v):
    v = (v or '').replace(',', '').strip()
    return int(v) if re.fullmatch(r'-?\d+', v) else None


def pick(rows, key):
    ids, pat = ACC[key]
    divs = ('BS',) if key == 'inv' else ('CF',) if key == 'ocf' else ('IS', 'CIS')
    for div in divs:
        part = [r for r in rows if r['sj_div'] == div]
        for i in ids:
            for r in part:
                if r['account_id'] == i:
                    return r
        for r in part:
            nm = re.sub(r'^[\dIVXⅠ-Ⅻ]+\s*\.\s*', '', r['account_nm'])
            if re.match(pat, re.sub(r'\s', '', nm)):
                return r
    return None


def fetch_report(corp, year, q, fs):
    d = dart_json('fnlttSinglAcntAll.json', corp_code=corp, bsns_year=year, reprt_code=REPRT[q], fs_div=fs)
    if not d:
        return None
    rows, out = d['list'], {'rcept': d['list'][0]['rcept_no'], 'fs': fs}
    for k in ACC:
        r = pick(rows, k)
        if not r:
            continue
        g = lambda f: num(r.get(f))
        if k == 'inv':
            out[k] = {'q': g('thstrm_amount')}
        elif k == 'ocf' or q == 4:         # 현금흐름과 사업보고서는 처음부터 쌓은 값만 있다
            out[k] = {'cum': g('thstrm_add_amount') if g('thstrm_add_amount') is not None else g('thstrm_amount'),
                      'pcum': next((x for x in (g('frmtrm_add_amount'), g('frmtrm_q_amount'), g('frmtrm_amount')) if x is not None), None)}
        else:
            o = {'q': g('thstrm_amount'), 'cum': g('thstrm_add_amount'), 'pq': g('frmtrm_q_amount'), 'pcum': g('frmtrm_add_amount')}
            if q == 1:                     # 1분기는 석 달치와 누적이 같다
                if o['pq'] is None:
                    o['pq'] = g('frmtrm_amount')
                for a, b in (('q', 'cum'), ('pq', 'pcum')):
                    if o[a] is None: o[a] = o[b]
                    if o[b] is None: o[b] = o[a]
            out[k] = o
    return out


def last_quarters(end, n):
    y, q = end
    out = []
    for _ in range(n):
        out.append((y, q))
        y, q = (y, q - 1) if q > 1 else (y - 1, 4)
    return out[::-1]


def qkey(y, q):
    return '%dQ%d' % (y, q)


def fetch_all(corp):
    """연결을 먼저 보고, 연결이 하나도 없는 회사만 별도로 받는다."""
    today = dt.date.today()
    want = [(y, q) for y in range(today.year - 6, today.year + 1) for q in (1, 2, 3, 4)
            if dt.date(y + (q == 4), q * 3 % 12 + 1, 1) <= today]
    for fs in ('CFS', 'OFS'):
        with ThreadPoolExecutor(6) as ex:
            got = dict(zip(want, ex.map(lambda a: fetch_report(corp, a[0], a[1], fs), want)))
        got = {k: v for k, v in got.items() if v}
        if got:
            return fs, got
    raise DartError('DART에 이 회사의 재무제표가 없어요.')


def merge_other_income(reports):
    """회사가 '기타영업수익'을 매출에 합쳐 다시 공시했으면, 이전 분기도 같은 기준으로 맞춘다."""
    def same(y, q):
        old, new = reports.get((y, q)) or {}, reports.get((y + 1, q)) or {}
        for now, prev in (('q', 'pq'), ('cum', 'pcum')):
            r, o, n = ((d.get(k) or {}).get(f) for d, k, f in ((old, 'rev', now), (old, 'oth', now), (new, 'rev', prev)))
            if r and o and n and abs(o) > abs(r) * 0.002 and abs(r + o - n) < abs(n) * 0.0005:
                return True
        return False
    if not any(same(y, q) for y, q in list(reports)):
        return None
    for rep in reports.values():
        if rep.get('rev') and rep.get('oth'):
            for f, v in rep['oth'].items():
                if v is not None and rep['rev'].get(f) is not None:
                    rep['rev'][f] += v
    return '회사가 기타영업수익을 매출에 합쳐 다시 공시해서, 이전 분기 매출도 같은 기준으로 맞췄어요.'


def build_quarters(reports):
    """보고서 묶음에서 석 달치 숫자를 만든다. 다음 해 보고서에 다시 적힌 값이 있으면 그 값을 쓴다."""
    end = max(reports)
    quarters, notes = {}, []
    merged = merge_other_income(reports)
    if merged:
        notes.append(merged)

    def ratio(y, q):
        a = ((reports.get((y, q)) or {}).get('rev') or {}).get('cum')
        b = ((reports.get((y + 1, q)) or {}).get('rev') or {}).get('pcum')
        return b / a if a and b else None

    def q4_problem(y):
        """1년치와 9월 누적의 기준이 다른지. 'old'=처음 공시끼리 계산, 'blank'=계산 불가, None=정상"""
        rf, r9 = ratio(y, 4), ratio(y, 3)
        if (y + 1, 4) in reports and rf is None and r9 and abs(r9 - 1) > 0.02:
            return 'old'
        # 다음 해 10~12월에 사업을 매각(중단영업)하면, 다음 해 사업보고서만 그 사업을 뺀 숫자가 된다
        nf, n9 = ratio(y + 1, 4), ratio(y + 1, 3)
        if rf and nf and n9 and nf - n9 > 0.02:
            return 'blank'
        return None

    def val(y, q, k, now, prev):
        """(값, 고친 값인지)"""
        old = ((reports.get((y, q)) or {}).get(k) or {}).get(now)
        new = ((reports.get((y + 1, q)) or {}).get(k) or {}).get(prev)
        if new is not None:
            return new, old is not None and old != new
        return old, False

    for y, q in last_quarters(end, QUARTERS):
        rec, how, fixed = {}, {}, []
        prob = q4_problem(y) if q == 4 else None
        for k in FLOW:
            if prob == 'blank' and k not in ('net',):
                continue
            if prob == 'old':
                a, b = (((reports.get((y, n)) or {}).get(k) or {}).get('cum') for n in (4, 3))
                if a is not None and b is not None:
                    rec[k], how[k] = a - b, '1년-9월누적(처음 공시 기준)'
                continue
            cum, fc = val(y, q, k, 'cum', 'pcum')
            v, f = (None, False) if q == 4 else val(y, q, k, 'q', 'pq')
            basis = '석 달치'
            if v is None and cum is not None and q > 1:
                before, fb = val(y, q - 1, k, 'cum', 'pcum')
                if before is not None:
                    v, f, basis = cum - before, fc or fb, '1년-9월누적' if q == 4 else '누적끼리 뺀 값'
                else:
                    v, f, basis = cum, fc, '연간' if q == 4 else '누적'
                    if k in MAIN:
                        notes.append('%s %s: 석 달치를 구할 수 없어 %s 숫자예요.' % (qkey(y, q), LABEL[k], basis))
            if v is not None:
                rec[k], how[k] = v, basis
                if f and k in MAIN:
                    fixed.append(LABEL[k])
        # 현금흐름: 누적끼리 빼기. 재고: 그 분기 말 잔액
        cum, _ = val(y, q, 'ocf', 'cum', 'pcum')
        if q > 1 and cum is not None:
            b, _ = val(y, q - 1, 'ocf', 'cum', 'pcum')
            cum = cum - b if b is not None else None
        if cum is not None:
            rec['ocf'] = cum
        inv = ((reports.get((y, q)) or {}).get('inv') or {}).get('q')
        if inv is not None:
            rec['inv'] = inv
        if prob == 'blank':
            rec['warn'] = ['그 뒤 사업을 매각해 1년치와 9월 누적의 기준이 달라요. 빼면 틀린 숫자가 나와서 비워 뒀어요.']
        elif prob == 'old':
            rec['warn'] = ['고쳐 적은 1년치를 찾지 못해, 1년치와 9월 누적 모두 처음 공시한 값으로 계산했어요.']
        rec['how'], rec['fixed'] = how, fixed
        own = reports.get((y, q))
        rec['rcept'] = own['rcept'] if own else None
        # 더하고 빼서 영업이익이 맞는지
        r, c, s, o = (rec.get(k) for k in ('rev', 'cogs', 'sga', 'op'))
        rec['split'] = False
        if (r is None or o is None) and rec.get('warn'):
            rec['why'] = rec['warn'][0]
        elif r is None or o is None:
            rec['why'] = 'DART 손익계산서에서 %s 줄을 찾지 못했어요.' % ('매출' if r is None else '영업이익')
        elif (c is None or s is None) and not rec.get('warn'):
            miss = '·'.join(LABEL[k] for k in ('cogs', 'sga') if rec.get(k) is None)
            rec['why'] = '%s를 따로 공시하지 않아 영업비용 하나로 보여줘요.' % miss
        elif c is None or s is None:
            rec['why'] = rec['warn'][0]
        elif abs(r - c - s - o) > max(abs(r) * 0.0005, 5_000_000):
            rec['why'] = '매출-매출원가-판관비가 영업이익과 %s억 달라요(다른 영업 항목이 있음). 그래서 영업비용 하나로 보여줘요.' % format(round((o - (r - c - s)) / 1e8), ',')
        else:
            rec['split'] = True
        quarters[qkey(y, q)] = rec
    return quarters, notes


# ---------- 공시 날짜와 주가 ----------
def disclosures(corp, kind, start):
    out, page = [], 1
    while True:
        d = dart_json('list.json', corp_code=corp, bgn_de=start, end_de=dt.date.today().strftime('%Y%m%d'),
                      pblntf_ty=kind, page_count=100, page_no=page)
        if not d:
            return out
        out += d['list']
        if page >= int(d.get('total_page', 1)):
            return out
        page += 1


def quarter_end(y, q):
    return dt.date(y + (q == 4), q * 3 % 12 + 1, 1) - dt.timedelta(days=1)


def announce_dates(corp, keys, fs):
    first = min(keys)
    lst = disclosures(corp, 'I', quarter_end(int(first[:4]), int(first[5])).strftime('%Y%m%d'))
    pre = [(i['rcept_dt'], i['rcept_no'], '연결' in i['report_nm']) for i in lst
           if re.search(r'영업\(잠정\)실적', i['report_nm']) and '자회사' not in i['report_nm'] and '전망' not in i['report_nm']]
    sep = not any(p[2] for p in pre)      # 연결 잠정실적을 내지 않는 회사(예: 대한항공)는 별도 잠정실적 날짜를 쓴다
    out = {}
    for k in keys:
        y, q = int(k[:4]), int(k[5])
        a = quarter_end(y, q).strftime('%Y%m%d')
        b = quarter_end(*((y, q + 1) if q < 4 else (y + 1, 1))).strftime('%Y%m%d')
        c = sorted(p for p in pre if a < p[0] <= b and (p[2] or sep))
        if c:
            out[k] = {'date': c[0][0], 'rcept': c[0][1], 'sep': sep}
    return out


def fetch_price(code):
    end = dt.date.today()
    q = urllib.parse.urlencode({'symbol': code, 'requestType': 1, 'startTime': (end - dt.timedelta(days=1105)).strftime('%Y%m%d'),
                                'endTime': end.strftime('%Y%m%d'), 'timeframe': 'week'})
    text = _get('https://api.finance.naver.com/siseJson.naver?' + q).decode('utf-8', 'replace')
    return [[m[1], int(m[2])] for m in re.finditer(r'\["(\d{8})",\s*\d+,\s*\d+,\s*\d+,\s*(\d+)', text)]


# ---------- 회사 하나 새로 받기 ----------
def path_of(code):
    return os.path.join(CACHE, code + '.json')


def latest_report(corp):
    start = (dt.date.today() - dt.timedelta(days=400)).strftime('%Y%m%d')
    lst = [i['rcept_no'] for i in disclosures(corp, 'A', start) if re.search(r'(분기|반기|사업)보고서', i['report_nm'])]
    return max(lst) if lst else ''


def refresh(code, force=False):
    """새 보고서가 있으면 실적까지, 없으면 주가와 발표일만 새로 받는다."""
    table = corp_table()
    if code not in table:
        raise DartError('상장사 목록에 없는 종목코드예요.')
    corp = table[code][0]
    name = next((c['name'] for c in companies() if c['code'] == code), table[code][1])
    old = load_json(path_of(code))
    newest = latest_report(corp)
    rec = dict(old) if old else {}
    changed = force or not old or old.get('newest') != newest
    if not old:
        info = dart_json('company.json', corp_code=corp) or {}
        if info.get('acc_mt', '12') != '12':
            raise DartError('%s은(는) %s월 결산 회사예요. 이 앱은 12월 결산 회사만 분기를 맞게 나눌 수 있어요.' % (name, info['acc_mt'].lstrip('0')))
    if changed:
        fs, reports = fetch_all(corp)
        quarters, notes = build_quarters(reports)
        rec.update(code=code, name=name, corp=corp, fs=fs, newest=newest, quarters=quarters, notes=notes)
    rec['name'] = name
    try:
        rec['announce'] = announce_dates(corp, list(rec['quarters']), rec['fs'])
    except DartError:
        rec.setdefault('announce', {})
    try:
        p = fetch_price(code)
        if p:
            rec['price'] = p
        rec['price_error'] = None if p else '네이버 증권에 주가가 없어요.'
    except Exception:
        rec['price_error'] = '주가를 새로 받지 못했어요.'
    rec.setdefault('price', [])
    rec['checked'] = dt.datetime.now().isoformat(timespec='seconds')
    rec['csv_ok'] = save_files(rec)
    save_json(path_of(code), rec)
    return rec


def safe_name(s):
    return re.sub(r'[\\/:*?"<>|]', '_', s)


def save_files(rec):
    base = os.path.join(DATA, '%s_%s' % (rec['code'], safe_name(rec['name'])))
    rows = []
    for k, r in rec['quarters'].items():
        hows = sorted({r['how'][m] for m in MAIN if m in r['how']})
        memo = ' / '.join(filter(None, [
            '비어 있음: ' + ', '.join(LABEL[m] for m in MAIN if m not in r) if any(m not in r for m in MAIN) else '',
            '회사가 나중에 고친 숫자: ' + ', '.join(r['fixed']) if r['fixed'] else '', *dict.fromkeys(r.get('warn', []) + [r.get('why', '')])]))
        rows.append([k, '연결' if rec['fs'] == 'CFS' else '별도'] + [r.get(m, '') for m in MAIN] +
                    [r.get('inv', ''), r.get('ocf', ''), ' + '.join(hows), memo, r['rcept'] or ''])
    a = save_csv(base + '_분기실적.csv', ['분기', '기준'] + [LABEL[m] for m in MAIN] +
                 ['재고', '영업현금', '계산 방법', '메모', '보고서번호'], rows)
    b = save_csv(base + '_주가.csv', ['날짜', '종가'], rec['price']) if rec['price'] else True
    return a and b


def load(code):
    return load_json(path_of(code))


if __name__ == '__main__':
    import sys
    sys.stdout.reconfigure(encoding='utf-8')
    corp_table()
    with ThreadPoolExecutor(4) as ex:
        for r in ex.map(lambda c: refresh(c['code'], force=True), companies()):
            print('\n##', r['name'], r['code'], r['fs'], '| 발표일', len(r['announce']), '| 주가', len(r['price']))
            for k, v in r['quarters'].items():
                f = lambda m: format(round(v[m] / 1e8), ',') if m in v else '(빈칸)'
                print(k, *['%10s' % f(m) for m in MAIN], '| 재고', f('inv'), '현금', f('ocf'), '|', v['split'], (r['announce'].get(k) or {}).get('date'),
                      '고침:' + ','.join(v['fixed']) if v['fixed'] else '', *v.get('warn', []), v.get('why', ''))
            for n in r['notes']:
                print('  !', n)
