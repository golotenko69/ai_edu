"""Проверки запуска после перезагрузки и восстановления локального прокси."""
import concurrent.futures
import importlib.machinery
import importlib.util
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import types
import unittest
from unittest import mock

from server import llm, model_services

REAL_POPEN = subprocess.Popen
FAKE_PROXY = '''
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        data = json.dumps({"data": [{"id": "test-model"}]}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
    def log_message(self, *args):
        pass
ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
'''


class ModelServicesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="aiedu-proxy-test-")
        self.root = Path(self.temp.name)
        self.data = self.root / "data"
        self.data.mkdir()
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        self.url = f"http://127.0.0.1:{self.port}/v1"
        (self.data / "gigachat.env").write_text(f"GPT2GIGA_PORT={self.port}\n", encoding="utf-8")
        self.exe = self.data / "gigachat-venv" / (
            "Scripts/gpt2giga.exe" if sys.platform == "win32" else "bin/gpt2giga")
        self.exe.parent.mkdir(parents=True)
        self.exe.touch()
        self.fake_proxy = self.root / "fake_proxy.py"
        self.fake_proxy.write_text(FAKE_PROXY, encoding="utf-8")
        self.processes = []
        self.root_patch = mock.patch.object(model_services, "ROOT", self.root)
        self.root_patch.start()

    def tearDown(self):
        for process in self.processes:
            if process.poll() is None:
                process.terminate()
            process.wait(timeout=5)
        self.root_patch.stop()
        self.temp.cleanup()

    def start_proxy(self, args, **kwargs):
        self.assertEqual(args, [str(self.exe), "--env-path", str(self.data / "gigachat.env")])
        process = REAL_POPEN([sys.executable, str(self.fake_proxy), str(self.port)], **kwargs)
        self.processes.append(process)
        return process

    def test_cold_start_waits_until_ready_and_reuses_proxy(self):
        with mock.patch.object(subprocess, "Popen", side_effect=self.start_proxy):
            self.assertTrue(model_services.ensure_gigachat(self.url, timeout=10))
            self.assertTrue(model_services.ensure_gigachat(self.url, timeout=10))
        self.assertEqual(len(self.processes), 1)
        self.assertIsNone(self.processes[0].poll())

    def test_simultaneous_requests_start_one_proxy(self):
        with mock.patch.object(subprocess, "Popen", side_effect=self.start_proxy):
            with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
                results = list(pool.map(lambda _: model_services.ensure_gigachat(self.url, timeout=15), range(4)))
        self.assertEqual(results, [True] * 4)
        self.assertEqual(len(self.processes), 1)

    def test_request_recovers_stopped_proxy_and_bypasses_system_proxy(self):
        with mock.patch.object(subprocess, "Popen", side_effect=self.start_proxy):
            model_services.ensure_gigachat(self.url, timeout=10)
            self.processes[0].terminate()
            self.processes[0].wait(timeout=5)
            with mock.patch("urllib.request.getproxies", return_value={"http": "http://127.0.0.1:1"}):
                result = llm._http_json(self.url + "/models", timeout=3)
        self.assertEqual(result["data"][0]["id"], "test-model")
        self.assertEqual(len(self.processes), 2)

    def test_other_providers_do_not_start_proxy(self):
        with mock.patch.object(subprocess, "Popen") as launch:
            self.assertFalse(model_services.ensure_gigachat("https://example.com/v1"))
            self.assertFalse(model_services.ensure_gigachat("http://127.0.0.1:11434/v1"))
        launch.assert_not_called()

    def test_missing_installation_reports_actionable_error(self):
        self.exe.unlink()
        with self.assertRaisesRegex(model_services.ModelServiceError, "README.md"):
            model_services.ensure_gigachat(self.url, timeout=2)

    def test_failed_start_reports_log_and_releases_lock(self):
        def fail(args, **kwargs):
            process = REAL_POPEN([sys.executable, "-c", "raise SystemExit(2)"], **kwargs)
            self.processes.append(process)
            return process

        with mock.patch.object(subprocess, "Popen", side_effect=fail):
            with self.assertRaisesRegex(model_services.ModelServiceError, "gigachat-proxy-autostart.log"):
                model_services.ensure_gigachat(self.url, timeout=5)
        with mock.patch.object(subprocess, "Popen", side_effect=self.start_proxy):
            self.assertTrue(model_services.ensure_gigachat(self.url, timeout=10))

    def test_desktop_starts_proxy_before_opening_browser(self):
        source = Path(__file__).resolve().parents[1] / "desktop/launcher.pyw"
        loader = importlib.machinery.SourceFileLoader("desktop_launcher_test", str(source))
        spec = importlib.util.spec_from_loader(loader.name, loader)
        desktop = importlib.util.module_from_spec(spec)
        loader.exec_module(desktop)
        events = []
        with mock.patch.multiple(desktop, ROOT=str(self.root), EXTERNAL_URL="", alive=lambda _: True,
                                 ensure_gigachat=lambda: events.append("proxy"),
                                 find_browser=lambda: events.append("browser") or "browser.exe", log=lambda _: None):
            with mock.patch.object(desktop.threading, "Thread"), \
                    mock.patch.object(subprocess, "Popen", return_value=types.SimpleNamespace(wait=lambda: None)):
                desktop.main()
        self.assertEqual(events, ["proxy", "browser"])


if __name__ == "__main__":
    unittest.main()
