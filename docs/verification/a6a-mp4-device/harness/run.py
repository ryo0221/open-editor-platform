import argparse
import http.server
import json
import platform
import subprocess
import tempfile
import time
from pathlib import Path
from uuid import uuid4

parser = argparse.ArgumentParser()
parser.add_argument('--chrome', required=True)
parser.add_argument('--out', required=True, type=Path)
parser.add_argument('--headful', action='store_true')
args = parser.parse_args()
out = args.out.resolve()
out.mkdir(parents=True)
source = Path(__file__).with_name('probe.html').read_bytes()
media_names = {'fixture.mp4', 'h264-only.mp4'}


class Loopback(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        name = self.path.removeprefix('/')
        if not name:
            kind, data = 'text/html; charset=utf-8', source
        elif name in media_names and (out / name).is_file():
            kind, data = 'video/mp4', (out / name).read_bytes()
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header('Content-Type', kind)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        name = self.path.removeprefix('/')
        length = int(self.headers.get('Content-Length', '0'))
        if name not in media_names | {'browser.json'} or not 0 < length <= 32 * 1024 * 1024:
            self.send_error(400)
            return
        try:
            with (out / name).open('xb') as stream:
                stream.write(self.rfile.read(length))
        except FileExistsError:
            self.send_error(409)
            return
        self.send_response(201)
        self.send_header('Content-Length', '0')
        self.end_headers()


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=8)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


with tempfile.TemporaryDirectory(prefix='oep-a6a-chrome-', ignore_cleanup_errors=True) as profile:
    flags = ['--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check']
    if not args.headful:
        flags.append('--headless')
    with http.server.HTTPServer(('127.0.0.1', 0), Loopback) as server:
        with (out / 'chrome.log').open('wb') as log:
            url = f'http://127.0.0.1:{server.server_port}/'
            command = [args.chrome, *flags, f'--user-data-dir={profile}', url]
            process = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT)
            try:
                server.timeout = 0.5
                deadline = time.monotonic() + 120
                while not (out / 'browser.json').is_file():
                    if process.poll() is not None or time.monotonic() >= deadline:
                        raise RuntimeError('Browser did not send its report. See chrome.log.')
                    server.handle_request()
            finally:
                stop(process)

report_path = out / 'browser.json'
report = json.loads(report_path.read_text(encoding='utf-8'))
report['runId'] = str(uuid4())
report['host'] = {
    'platform': platform.platform(), 'architecture': platform.machine(),
    'osRelease': platform.freedesktop_os_release().get('PRETTY_NAME') if platform.system() == 'Linux'
        else platform.platform(),
    'python': platform.python_version(), 'browserFlags': flags,
}
report_path.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
print(report_path)
