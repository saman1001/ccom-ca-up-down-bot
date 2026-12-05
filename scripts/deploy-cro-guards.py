"""Remote half of deploy-cro-guards.mjs. Only the six runtime files are installed."""
import base64
import fcntl
import hashlib
import http.client
import json
import math
import os
from pathlib import Path
import pwd
import re
import shutil
import stat
import subprocess
import tempfile
import time

ROOT = Path('/opt/ccom-ca-up-down-bot')
SOURCES = tuple('src/' + name + '.js' for name in
                ('batchStrategy', 'bot', 'config', 'instrumentRules', 'makerOrders', 'webServer'))
TESTS = ('scripts/test-market-data-safety.mjs', 'scripts/test-order-minimum.mjs')
CRO = 'ccom-updown.service'
WEB = 'ccom-updown-web.service'
NMR = 'ccom-updown-nmr-usd.service'


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def direct(path):
    require(path.resolve() == path, 'Unexpected symlink at ' + str(path))
    return path


def service(unit):
    fields = ['ActiveState', 'MainPID', 'InvocationID', 'WorkingDirectory']
    cmd = ['systemctl', 'show', unit] + ['--property=' + field for field in fields]
    return dict(line.split('=', 1) for line in subprocess.check_output(cmd, text=True).splitlines())


def running(unit):
    info = service(unit)
    require(info['ActiveState'] == 'active' and int(info['MainPID']) > 0 and
            info['WorkingDirectory'] == str(ROOT) and re.fullmatch('[a-f0-9]{32}', info['InvocationID']),
            'Unexpected service state for ' + unit)
    return info


def settings(unit, filename, keys):
    pid = running(unit)['MainPID']
    values = {}
    for line in direct(ROOT / filename).read_text().splitlines():
        key, sep, value = line.strip().partition('=')
        if sep and key.strip() in keys:
            values.setdefault(key.strip(), value.strip().strip('"\''))
    for item in Path('/proc', pid, 'environ').read_bytes().split(b'\0'):
        key, _, value = item.partition(b'=')
        if key.decode(errors='replace') in keys:
            values[key.decode()] = value.decode()
    if 'ENV_FILE' in keys:
        require((ROOT / values.get('ENV_FILE', '.env')).resolve() == ROOT / filename,
                'Unexpected effective config path for ' + unit)
    return values


def check_settings(files):
    key = 'MAX_SUSPICIOUS_PRICE_BLOCK_HOURS'
    cro = settings(CRO, '.env.cro-usd', {'ENV_FILE', 'INSTRUMENT', key, 'MAX_SUSPICIOUS_PRICE_MOVE_PCT'})
    require(cro.get('INSTRUMENT') == 'CRO_USD' and float(cro.get(key, 168)) == 168 and
            float(cro.get('MAX_SUSPICIOUS_PRICE_MOVE_PCT', 25)) == 25, 'CRO settings differ from this release')
    # The earlier config defaulted NMR to 24 h. Preserve its explicit pair override.
    config = direct(ROOT / 'src/config.js').read_bytes().replace(b'\r\n', b'\n')
    if sha(config) == files['src/config.js']['baselines'][1]:
        nmr = settings(NMR, '.env.nmr-usd', {'ENV_FILE', key})
        require(key in nmr and math.isfinite(float(nmr[key] or '0')), 'This release would change the NMR timeout')


def web_ready():
    port = int(settings(WEB, '.env.web', {'WEB_PORT'}).get('WEB_PORT', 8787))
    for _ in range(20):
        conn = http.client.HTTPConnection('127.0.0.1', port, timeout=1)
        try:
            conn.request('GET', '/api/dashboard')
            require(conn.getresponse().status == 401, 'Dashboard did not require authentication')
            return
        except OSError:
            time.sleep(0.25)
        finally:
            conn.close()
    raise RuntimeError('Dashboard did not respond on its local port')


def backup_sources(backup, files):
    if not backup.exists():
        pending = Path(tempfile.mkdtemp(prefix='.cro-guards-backup-', dir=backup.parent))
        for name in SOURCES:
            live = direct(ROOT / name)
            data = live.read_bytes()
            require(sha(data.replace(b'\r\n', b'\n')) in files[name]['baselines'] + [files[name]['sha256']],
                    'Unreviewed production version of ' + name)
            dest = pending / live.name
            dest.write_bytes(data)
            dest.chmod(0o600)
            require(sha(dest.read_bytes()) == sha(data), 'Backup verification failed for ' + name)
        pending.rename(backup)
    for name in SOURCES:
        saved = direct(backup / Path(name).name).read_bytes()
        require(sha(saved.replace(b'\r\n', b'\n')) in files[name]['baselines'] + [files[name]['sha256']],
                'Unrecognized backup of ' + name)
    print('Verified source backup:', backup, flush=True)


def validate_candidate(data):
    with tempfile.TemporaryDirectory(prefix='ccom-guard-tests-') as tmp:
        stage = Path(tmp)
        (stage / 'src').mkdir()
        (stage / 'scripts').mkdir()
        for name, content in data.items():
            (stage / name).write_bytes(content)
        for name in ('package.json', 'src/marketDataSafety.js', 'src/sqliteStore.js'):
            shutil.copyfile(direct(ROOT / name), stage / name)
        # This tree contains only code and synthetic tests. The test user receives an empty environment.
        test_group = pwd.getpwnam('nobody').pw_gid
        for path in [stage, *stage.rglob('*')]:
            os.chown(path, -1, test_group)
            path.chmod(0o750 if path.is_dir() else 0o640)
        node = ['/usr/sbin/runuser', '-u', 'nobody', '--', '/usr/bin/env', '-i', 'PATH=/usr/bin:/bin', '/usr/bin/node']
        for name in SOURCES:
            subprocess.run(node + ['--check', name], cwd=stage, check=True)
        for name in TESTS:
            subprocess.run(node + [name], cwd=stage, check=True)


def replace_source(path, content):
    meta = path.stat()
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.cro-guards-', delete=False) as out:
        temp = Path(out.name)
        try:
            out.write(content)
            out.flush()
            os.fchown(out.fileno(), meta.st_uid, meta.st_gid)
            os.fchmod(out.fileno(), stat.S_IMODE(meta.st_mode))
            os.fsync(out.fileno())
            os.replace(temp, path)
        finally:
            temp.unlink(missing_ok=True)


def install(backup, files, data):
    check_settings(files)
    web_ready()
    backup_sources(backup, files)
    validate_candidate(data)
    changed = []
    try:
        for name in SOURCES:
            live = direct(ROOT / name)
            current = live.read_bytes()
            if sha(current) == files[name]['sha256']:
                continue
            require(current == (backup / live.name).read_bytes(), 'File changed during deployment: ' + name)
            replace_source(live, data[name])
            changed.append(name)
        check_files(files)
    except Exception:
        for name in reversed(changed):
            live = direct(ROOT / name)
            require(live.read_bytes() == data[name], 'Concurrent change while restoring ' + name)
            replace_source(live, (backup / live.name).read_bytes())
        raise

    marker = backup / 'activation.json'
    if changed or not marker.exists():
        before = {unit: running(unit)['InvocationID'] for unit in (WEB, CRO)}
        temp = backup / 'activation.new'
        temp.write_text(json.dumps(before))
        temp.replace(marker)
    before = json.loads(marker.read_text())
    # An interrupted SSH session can resume without starting another trading tick.
    for unit in (WEB, CRO):
        try:
            if service(unit)['InvocationID'] == before[unit]:
                subprocess.run(['systemctl', 'restart', unit], check=True)
            require(running(unit)['InvocationID'] != before[unit], 'New invocation not active for ' + unit)
            if unit == WEB:
                web_ready()
        except Exception:
            if unit == WEB and service(CRO)['InvocationID'] == before[CRO]:
                check_files(files)
                for name in SOURCES:
                    replace_source(direct(ROOT / name), (backup / Path(name).name).read_bytes())
                subprocess.run(['systemctl', 'restart', WEB], check=True)
                web_ready()
                print('Restored original sources and dashboard before trading worker activation.', flush=True)
            raise
        print('Active:', unit, flush=True)


def check_files(files):
    for name in SOURCES:
        require(sha(direct(ROOT / name).read_bytes()) == files[name]['sha256'], 'Installed hash mismatch: ' + name)


def main(release):
    files = release['files']
    require(set(files) == set(SOURCES + TESTS) and re.fullmatch('[a-f0-9]{40}', release['revision']),
            'Invalid deployment manifest')
    data = {name: base64.b64decode(entry['data'], validate=True) for name, entry in files.items()}
    for name, content in data.items():
        require(sha(content) == files[name]['sha256'], 'Payload verification failed for ' + name)
    base = direct(ROOT / 'backups')
    base.mkdir(mode=0o700, exist_ok=True)
    key = sha(''.join(files[name]['sha256'] for name in SOURCES).encode())[:16]
    backup = direct(base / ('cro-guards-' + key))
    lock = os.open(base, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if release['operation'] == 'install':
            install(backup, files, data)
        else:
            require(release['operation'] == 'verify', 'Unknown deployment operation')
            check_files(files)
            check_settings(files)
            before = json.loads(direct(backup / 'activation.json').read_text())
            for unit in (WEB, CRO):
                require(running(unit)['InvocationID'] != before[unit], 'Old invocation for ' + unit)
            web_ready()
            print('Fresh SSH verification: six SHA-256 matches, CRO and authenticated dashboard active.')
            print('Deployed revision:', release['revision'])
    finally:
        os.close(lock)
