"""Запуск локального прокси GigaChat, выбранного в настройках модели."""
import contextlib
import os
from pathlib import Path
import subprocess
import threading
import time
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}
_LOCK = threading.Lock()
_LOCAL_HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class ModelServiceError(Exception):
    pass


def is_loopback_url(url):
    return urllib.parse.urlsplit(url).hostname in LOOPBACK_HOSTS


def _proxy_port(env_file):
    if env_file.is_file():
        for line in env_file.read_text(encoding="utf-8-sig").splitlines():
            key, sep, value = line.partition("=")
            if sep and key.strip() == "GPT2GIGA_PORT":
                try:
                    return int(value.split(" #", 1)[0].strip().strip("\"'"))
                except ValueError:
                    raise ModelServiceError("Некорректный GPT2GIGA_PORT в data/gigachat.env")
    return 8090


def _healthy(origin):
    try:
        with _LOCAL_HTTP.open(origin + "/health", timeout=1) as response:
            return response.status == 200
    except (OSError, ValueError):
        return False


@contextlib.contextmanager
def _startup_lock(data_dir, deadline):
    """Один запуск при одновременном открытии нескольких окон приложения."""
    if not _LOCK.acquire(timeout=max(0, deadline - time.monotonic())):
        raise ModelServiceError("Не удалось дождаться запуска прокси GigaChat")
    try:
        with (data_dir / "gigachat-startup.lock").open("a+b") as lock_file:
            if os.name == "nt":
                import msvcrt
                if lock_file.seek(0, os.SEEK_END) == 0:
                    lock_file.write(b"0")
                    lock_file.flush()

                def lock():
                    lock_file.seek(0)
                    msvcrt.locking(lock_file.fileno(), msvcrt.LK_NBLCK, 1)

                def unlock():
                    lock_file.seek(0)
                    msvcrt.locking(lock_file.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl

                def lock():
                    fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)

                def unlock():
                    fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)

            while True:
                try:
                    lock()
                    break
                except OSError:
                    if time.monotonic() >= deadline:
                        raise ModelServiceError("Не удалось дождаться запуска прокси GigaChat")
                    time.sleep(0.1)
            try:
                yield
            finally:
                unlock()
    finally:
        _LOCK.release()


def ensure_gigachat(url, timeout=30):
    """Дождаться локального gpt2giga или запустить его. Другие API не затрагиваются."""
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != "http" or parsed.hostname not in LOOPBACK_HOSTS:
        return False
    data_dir = ROOT / "data"
    env_file = data_dir / "gigachat.env"
    if parsed.port != _proxy_port(env_file):
        return False
    origin = urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, "", "", ""))
    if _healthy(origin):
        return True
    if not env_file.is_file():
        raise ModelServiceError("Для подключения GigaChat нужен файл data/gigachat.env")
    executable = data_dir / "gigachat-venv" / ("Scripts/gpt2giga.exe" if os.name == "nt" else "bin/gpt2giga")
    if not executable.is_file():
        raise ModelServiceError("Не установлен прокси GigaChat. Установите его по инструкции в README.md")

    deadline = time.monotonic() + timeout
    try:
        with _startup_lock(data_dir, deadline):
            if _healthy(origin):
                return True
            log_path = data_dir / "gigachat-proxy-autostart.log"
            env = dict(os.environ, PYTHONUNBUFFERED="1", PYTHONIOENCODING="utf-8")
            options = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {"start_new_session": True}
            with log_path.open("ab") as output:
                process = subprocess.Popen(
                    [str(executable), "--env-path", str(env_file)], cwd=str(ROOT),
                    stdin=subprocess.DEVNULL, stdout=output, stderr=output, env=env, **options)
            (data_dir / "gigachat-proxy.pid").write_text(str(process.pid), encoding="ascii")
            while time.monotonic() < deadline:
                if _healthy(origin):
                    return True
                if process.poll() is not None:
                    raise ModelServiceError("Прокси GigaChat завершился при запуске. Подробности: " + str(log_path))
                time.sleep(0.2)
            raise ModelServiceError("Прокси GigaChat не запустился вовремя. Подробности: " + str(log_path))
    except OSError as error:
        raise ModelServiceError("Не удалось запустить прокси GigaChat: " + str(error)) from error
