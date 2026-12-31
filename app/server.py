# -*- coding: utf-8 -*-
"""'호섭의 DART' 앱. 내 PC 안에서만 열리는 작은 웹 서버."""
import datetime as dt, json, os, re, sys, threading, time, traceback, urllib.request, webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

if sys.stdout is None:                     # pythonw 로 켜면 글자를 쓸 창이 없다
    sys.stdout = sys.stderr = open(os.devnull, 'w')
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import briefing, dart, sync

HOST, PORT = '127.0.0.1', 8800
URL = 'http://%s:%d' % (HOST, PORT)
APP = 'hoseop-dart'
STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'static')
TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png', '.webmanifest': 'application/manifest+json'}
RECHECK = 600                              # 새 보고서를 10분에 한 번까지만 확인

_state = threading.Lock()
_working, _errors, _tried = set(), {}, {}
_alive, _last_left, _bye = 0, time.time(), 0.0


def log(text):
    try:
        with open(os.path.join(dart.CACHE, 'app.log'), 'a', encoding='utf-8') as f:
            f.write('%s %s\n' % (dt.datetime.now().isoformat(timespec='seconds'), text))
    except OSError:
        pass


def refresh_later(code):
    with _state:
        if code in _working:
            return
        _working.add(code)
        _tried[code] = time.time()

    def work():
        try:
            dart.refresh(code)
            _errors.pop(code, None)
        except dart.DartError as e:
            _errors[code] = str(e)
        except Exception as e:
            _errors[code] = '새로 받다가 문제가 생겼어요 (%s).' % type(e).__name__
            log(''.join(traceback.format_tb(e.__traceback__)) + type(e).__name__)
        finally:
            with _state:
                _working.discard(code)
    threading.Thread(target=work, daemon=True).start()


def company(code):
    rec = dart.load(code)
    last = _tried.get(code, 0)
    if rec:
        last = max(last, dt.datetime.fromisoformat(rec['checked']).timestamp())
    if time.time() - last > (RECHECK if rec else 30):
        refresh_later(code)
    return {'data': rec, 'refreshing': code in _working, 'error': _errors.get(code)}


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *a):
        pass

    def send(self, body, kind='application/json; charset=utf-8', code=200):
        if not isinstance(body, bytes):
            body = json.dumps(body, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', kind)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'max-age=604800' if kind == 'font/woff2' else 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(body)

    def trusted(self):
        """다른 웹사이트가 이 앱을 몰래 부르지 못하게 막는다."""
        ok = {'%s:%d' % (HOST, PORT), 'localhost:%d' % PORT}
        origin = self.headers.get('Origin')
        return self.headers.get('Host') in ok and (not origin or origin.replace('http://', '') in ok)

    def do_GET(self):
        self.route(False)

    def do_POST(self):
        self.route(True)

    def route(self, post):
        try:
            if not self.trusted():
                return self.send({'error': '허용되지 않은 접근'}, code=403)
            n = int(self.headers.get('Content-Length') or 0)
            raw = self.rfile.read(min(n, 10000)) if n else b''
            path, _, query = self.path.partition('?')
            if post and path != '/api/bye' and 'json' not in (self.headers.get('Content-Type') or ''):
                return self.send({'error': '허용되지 않은 접근'}, code=403)
            self.answer(post, path, query, json.loads(raw) if post and raw and path != '/api/bye' else {})
        except (ConnectionError, TimeoutError):
            self.close_connection = True
        except dart.DartError as e:
            self.send({'error': str(e)}, code=400)
        except Exception as e:
            log(traceback.format_exc() if not isinstance(e, OSError) else type(e).__name__)
            self.send({'error': '앱 안에서 문제가 생겼어요.'}, code=500)

    def answer(self, post, path, query, body):
        global _bye
        if path == '/api/ping':
            return self.send({'app': APP})
        if path == '/api/alive':
            return self.alive()
        if path == '/api/bye' and post:
            _bye = time.time()
            return self.send({})
        if path == '/api/sync':
            return self.send(sync.status())
        if path == '/api/companies':
            if post:
                code = lambda k: body.get(k) if re.fullmatch(r'[0-9A-Z]{6}', str(body.get(k) or '')) else None
                dart.edit_companies(code('add'), code('remove'))
            return self.send(dart.companies())
        if path == '/api/search':
            return self.send(dart.search_corp(urllib.parse.parse_qs(query).get('q', [''])[0]))
        m = re.fullmatch(r'/api/company/([0-9A-Z]{6})', path)
        if m:
            return self.send(company(m[1]))
        m = re.fullmatch(r'/api/briefing/([0-9A-Z]{6})/(\d{4}Q[1-4])', path)
        if m:
            rec = dart.load(m[1])
            return self.send(briefing.status(rec, m[2], start=post) if rec else {'state': 'none'})
        name = 'index.html' if path == '/' else path.lstrip('/')
        ext = os.path.splitext(name)[1]
        file = os.path.join(STATIC, os.path.basename(name))
        if ext in TYPES and os.path.isfile(file):
            with open(file, 'rb') as f:
                return self.send(f.read(), TYPES[ext])
        self.send({'error': '없는 주소'}, code=404)

    def alive(self):
        """화면이 열려 있는 동안 이어져 있는 줄. 끊기면 화면이 닫힌 것으로 본다."""
        global _alive, _last_left
        self.close_connection = True
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        with _state:
            _alive += 1
        try:
            while True:
                self.wfile.write(b': on\n\n')
                self.wfile.flush()
                time.sleep(2)
        except OSError:
            pass
        finally:
            with _state:
                _alive -= 1
                _last_left = time.time()


def watch(server):
    """화면을 닫으면 15초쯤 뒤에 끈다. 닫는다는 신호 없이 끊기면(절전, 탭 재우기) 10분 기다린다."""
    start = time.time()
    while True:
        time.sleep(1)
        now = time.time()
        with _state:
            alive, left = _alive, _last_left
        if alive:
            continue
        if left <= start:                  # 아직 화면이 한 번도 열리지 않음
            if now - start < 120:
                continue
        elif now - left < (15 if abs(left - _bye) < 8 else 600):
            continue
        briefing.stop_all()
        sync.run(wait=False)               # 끄기 전에 남은 변경을 폰 쪽에 올린다
        log('화면이 닫혀 앱을 끕니다.')
        os._exit(0)


def already_running():
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(URL + '/api/ping', timeout=2) as r:
            return json.load(r).get('app') == APP
    except Exception:
        return False


class Server(ThreadingHTTPServer):
    allow_reuse_address = False            # 두 번 켜지지 않게
    daemon_threads = True


def tell(text):
    import ctypes
    ctypes.windll.user32.MessageBoxW(0, text, '호섭의 DART', 0x40)


def main():
    quiet = '--no-browser' in sys.argv
    if already_running():
        return quiet or webbrowser.open(URL)
    try:
        server = Server((HOST, PORT), Handler)
    except OSError:
        time.sleep(2)                      # 거의 동시에 두 번 눌렀을 때
        if already_running():
            return quiet or webbrowser.open(URL)
        return tell('다른 프로그램이 8800번 주소를 쓰고 있어서 켤 수 없어요.\n그 프로그램을 끄거나 PC를 다시 시작한 뒤 눌러 주세요.')
    os.makedirs(dart.CACHE, exist_ok=True)
    threading.Thread(target=watch, args=(server,), daemon=True).start()
    threading.Thread(target=sync.loop, daemon=True).start()
    if not quiet:
        threading.Timer(0.3, webbrowser.open, (URL,)).start()
    server.serve_forever()


if __name__ == '__main__':
    main()
