"""Текстовые файлы учебной сессии и неизменяемые копии при сдаче."""
import io
import ntpath
import re
from pathlib import PureWindowsPath
from zipfile import ZIP_DEFLATED, ZipFile

from . import db

FILE_FORMATS = ("project", "document", "presentation")
AGENT_INSTRUCTIONS = (
    "Если студент просит создать или изменить текстовый файл, предложи его полное содержимое "
    "в отдельном блоке Markdown. После открывающих трёх обратных кавычек напиши file: и путь, "
    "например file:src/main.cpp. Один файл на блок. Студент подтвердит сохранение в интерфейсе. "
    "Пока студент не подтвердил действие, файл ещё не сохранён."
)
SCHEMA = """
CREATE TABLE IF NOT EXISTS session_files (
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    content TEXT NOT NULL,
    PRIMARY KEY (session_id, path)
);
CREATE TABLE IF NOT EXISTS submission_files (
    submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    content TEXT NOT NULL,
    PRIMARY KEY (submission_id, path)
);
CREATE TRIGGER IF NOT EXISTS snapshot_submission_files AFTER INSERT ON submissions
BEGIN
    INSERT INTO submission_files (submission_id, path, content)
    SELECT NEW.id, path, content FROM session_files WHERE session_id = NEW.session_id;
END;
"""


def _reserved_name(name):
    if hasattr(ntpath, "isreserved"):
        return ntpath.isreserved(name)
    return PureWindowsPath(name).is_reserved()


def safe_path(path):
    """Проверить относительный путь до записи на диск, в том числе для Windows."""
    if not isinstance(path, str) or not path or len(path) > 240:
        raise ValueError("Введите относительный путь к файлу (до 240 символов)")
    parts = path.split("/")
    if any(not p or p in (".", "..") or p.endswith((" ", "."))
           or re.search(r'[<>:"\\|?*\x00-\x1f]', p)
           or _reserved_name(p) for p in parts):
        raise ValueError("Недопустимый путь к файлу")
    return path


def proposals(text):
    files = {}
    for match in re.finditer(r"^`{3}file:([^\r\n]+)\r?\n(.*?)^`{3}[ \t]*\r?$", text, re.M | re.S):
        try:
            path = safe_path(match[1].strip())
        except ValueError:
            continue
        files[path] = match[2]
    return files


def list_files(sid, submission_id=None):
    if submission_id is not None:
        return db.q("SELECT path, length(CAST(content AS BLOB)) AS size FROM submission_files "
                    "WHERE submission_id=? ORDER BY path", (submission_id,))
    return db.q("SELECT path, length(CAST(content AS BLOB)) AS size FROM session_files "
                "WHERE session_id=? ORDER BY path", (sid,))


def get_file(sid, path, submission_id=None):
    path = safe_path(path)
    if submission_id is not None:
        return db.q1("SELECT content FROM submission_files WHERE submission_id=? AND path=?", (submission_id, path))
    return db.q1("SELECT content FROM session_files WHERE session_id=? AND path=?", (sid, path))


def archive(sid, submission_id=None):
    if submission_id is None:
        rows = db.q("SELECT path, content FROM session_files WHERE session_id=? ORDER BY path", (sid,))
    else:
        rows = db.q("SELECT path, content FROM submission_files WHERE submission_id=? ORDER BY path", (submission_id,))
    if not rows:
        raise ValueError("Добавьте файлы проекта перед скачиванием")
    out = io.BytesIO()
    with ZipFile(out, "w", ZIP_DEFLATED) as z:
        for row in rows:
            z.writestr(safe_path(row["path"]), row["content"])
    return out.getvalue()


def save(sid, path, content):
    safe_path(path)
    if not isinstance(content, str) or len(content.encode("utf-8")) > 200_000:
        raise ValueError("Текстовый файл может занимать до 200 КБ")
    # Вызывается в одной транзакции с проверкой прав и записью события.
    files = list_files(sid)
    folded = path.casefold()
    for f in files:
        other = f["path"].casefold()
        if f["path"] != path and (folded == other or folded.startswith(other + "/") or other.startswith(folded + "/")):
            raise ValueError("Имя конфликтует с существующим файлом или каталогом")
    if len(files) >= 200 and not any(f["path"] == path for f in files):
        raise ValueError("В работе можно сохранить до 200 файлов")
    db.ex("INSERT INTO session_files(session_id, path, content) VALUES (?,?,?) "
          "ON CONFLICT(session_id, path) DO UPDATE SET content=excluded.content", (sid, path, content))


def model_context(sid):
    files = list_files(sid)
    if not files:
        return "В учебной работе пока нет файлов."
    parts = ["Файлы учебной работы:", "\n".join(f["path"] for f in files)]
    remaining = 12000
    for file in files:
        if remaining <= 0:
            break
        row = db.q1("SELECT substr(content, 1, ?) AS excerpt FROM session_files WHERE session_id=? AND path=?",
                    (min(remaining, 4000), sid, file["path"]))
        if row:
            parts.extend([file["path"], row["excerpt"]])
            remaining -= len(row["excerpt"])
    return "\n".join(parts)
