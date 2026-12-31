# -*- coding: utf-8 -*-
"""PC에서 바뀐 내용(기업 목록, 새 실적, 브리핑, 화면)을 인터넷 서버에 올리는 부분."""
import datetime as dt, os, shutil, subprocess, threading, time
import dart

NO_WINDOW = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
QUIET = 60                                 # 고치는 도중에 올리지 않도록, 마지막 수정 뒤 기다리는 초
_lock = threading.Lock()
_info = {'on': False, 'time': None, 'error': None}


def _git(*args, timeout=90):
    exe = shutil.which('git') or r'C:\Program Files\Git\cmd\git.exe'
    env = dict(os.environ, GIT_TERMINAL_PROMPT='0', GCM_INTERACTIVE='never')
    p = subprocess.run([exe, '-c', 'core.quotepath=false', *args], cwd=dart.ROOT, env=env, stdin=subprocess.DEVNULL,
                       capture_output=True, timeout=timeout, creationflags=NO_WINDOW)
    if p.returncode:
        raise RuntimeError('git %s 실패' % args[0])
    return p.stdout.decode('utf-8', 'replace')


def ready():
    return os.path.isdir(os.path.join(dart.ROOT, '.git'))


def _changed():
    """올릴 만한 변화만. 주가와 확인 시각은 서버가 스스로 받으므로 그것만 바뀌었을 때는 올리지 않는다."""
    out = [line[3:].split(' -> ')[-1].strip('"') for line in _git('status', '--porcelain', '-uall').splitlines()]
    return [p for p in out if not p.startswith('data/cache/') and not p.endswith('_주가.csv')]


def _leaks():
    """인증키가 섞인 파일이 하나라도 있으면 올리지 않는다."""
    try:
        key = dart.api_key().encode()
    except dart.DartError:
        return False
    for p in _git('diff', '--cached', '--name-only', '--diff-filter=d').splitlines():
        with open(os.path.join(dart.ROOT, p.strip('"')), 'rb') as f:
            if os.path.basename(p) == '.env' or key in f.read():
                return True
    return False


def run(wait=True):
    if not ready() or not _lock.acquire(timeout=100):
        return False
    try:
        _info['on'] = True
        files = _changed()
        if files:
            stamps = [os.path.getmtime(p) for p in (os.path.join(dart.ROOT, f) for f in files) if os.path.exists(p)]
            if wait and stamps and time.time() - max(stamps) < QUIET:
                return False
            _git('add', '-A')
            if _leaks():
                _git('reset')
                raise RuntimeError('인증키가 든 파일이 있어 올리지 않음')
            _git('commit', '-m', 'PC에서 바뀐 내용 반영')
        if int(_git('rev-list', '--count', 'origin/main..HEAD')):
            _git('push', 'origin', 'HEAD:main')
            _info['time'] = dt.datetime.now().isoformat(timespec='seconds')
        _info['error'] = None
        return True
    except Exception as e:
        _info['error'] = str(e) if isinstance(e, RuntimeError) else type(e).__name__
        return False
    finally:
        _lock.release()


def status():
    return dict(_info)


def loop():
    while True:
        run()
        time.sleep(30)


if __name__ == '__main__':
    import sys
    sys.stdout.reconfigure(encoding='utf-8')
    print(run(wait=False), status())
