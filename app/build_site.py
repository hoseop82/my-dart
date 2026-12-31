# -*- coding: utf-8 -*-
"""폰에서 볼 인터넷용 화면(site 폴더)을 만든다. --refresh 를 붙이면 새 실적과 주가부터 받는다."""
import glob, json, os, re, shutil, sys
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dart

STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'static')
SITE = os.path.join(dart.ROOT, 'site')


def update(code):
    """DART가 안 되면 주가만이라도 새로 받고, 그것도 안 되면 저장해 둔 숫자를 그대로 쓴다."""
    try:
        r = dart.refresh(code)
        return '%s: 새로 확인함, 최근 분기 %s' % (code, max(r['quarters'])), True
    except Exception as e:
        why = str(e) if isinstance(e, dart.DartError) else type(e).__name__
    try:
        rec, price = dart.load(code), dart.fetch_price(code)
        if rec and price:
            rec['price'] = price
            dart.save_json(dart.path_of(code), rec)
            return '%s: 주가만 새로 받음 (%s)' % (code, why), False
    except Exception:
        pass
    return '%s: 저장해 둔 숫자 사용 (%s)' % (code, why), False


def write(name, obj):
    dart.write_text(os.path.join(SITE, 'data', name), json.dumps(obj, ensure_ascii=False, separators=(',', ':')))


def build():
    shutil.rmtree(SITE, ignore_errors=True)
    shutil.copytree(STATIC, SITE)
    page = os.path.join(SITE, 'index.html')
    with open(page, encoding='utf-8') as f:
        html = f.read()
    dart.write_text(page, html.replace('<html lang="ko">', '<html lang="ko" data-site>'))
    shown = []
    for c in dart.companies():
        rec = dart.load(c['code'])
        if rec:
            shown.append(c)
            write('company-%s.json' % c['code'], rec)
    write('companies.json', shown)
    codes = {c['code'] for c in shown}
    for f in glob.glob(os.path.join(dart.DATA, 'briefings', '*.json')):
        b = dart.load_json(f)
        if b and b['code'] in codes and re.fullmatch(r'\d{4}Q[1-4]', b['quarter']):
            b.pop('dropped', None)
            write('briefing-%s-%s.json' % (b['code'], b['quarter']), b)
    return len(shown)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    if '--refresh' in sys.argv:
        with ThreadPoolExecutor(4) as ex:
            res = list(ex.map(lambda c: update(c['code']), dart.companies()))
        for text, ok in res:
            print(('' if ok else '::warning::') + text)
    print('회사 %d곳으로 화면을 만들었어요.' % build())
