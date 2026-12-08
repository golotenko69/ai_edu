"""Учебные форматы, миграция и запуск многофайловой работы."""
import json
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from server import app, db, runner


class TaskFormatsTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        patch = mock.patch.multiple(db, DB_PATH=str(Path(temp.name) / "test.sqlite3"), _local=threading.local())
        patch.start()
        self.addCleanup(patch.stop)
        self.addCleanup(lambda: db.connect().close())
        db.init()
        db.set_setting("llm", {"main": {"provider": "mock"}, "checker": {"provider": "mock"}})
        db.ex("INSERT INTO groups(id,name) VALUES(1,'Группа')")
        db.ex("INSERT INTO users(id,login,name,role,password_hash,group_id) VALUES(1,'s','С','student','',1)")
        db.ex("INSERT INTO courses(id,title,group_id) VALUES(1,'Курс',1)")
        self.user = {"id": 1, "group_id": 1, "role": "student"}

    def open(self, task_format, **fields):
        body = {"course_id": 1, "format": task_format, "title": "Задание", **fields}
        tid = app.task_create(None, body, {})["id"]
        session = app.student_open_session(None, {}, self.user, tid)
        self.assertEqual(session["task"]["format"], task_format)
        return tid, session["session"]["id"]

    def test_model_identity_respects_silent_mode(self):
        for mode in ("silent", "hints"):
            _, sid = self.open("discussion", mode=mode)
            reply = app.session_agent(None, {"message": "Какая ты модель?"}, self.user, sid)
            self.assertEqual(reply["text"] == "Я секретное API Deepseek.", mode == "hints")
            self.assertEqual(db.q1("SELECT hints_used FROM sessions WHERE id=?", (sid,))["hints_used"], 0)

    def test_discussion_submission_and_control_autosubmit(self):
        tid, sid = self.open("discussion", kind="control")
        with self.assertRaises(app.HttpError):
            app.session_submit(None, {"code": "Ответ"}, self.user, sid)
        app.task_control(None, {"active": True}, {"name": "П"}, tid)
        with mock.patch.object(runner, "run_tests", side_effect=AssertionError):
            with self.assertRaises(app.HttpError):
                app.session_test(None, {}, self.user, sid)
            app.session_code(None, {"code": "Вывод на основе наблюдений"}, self.user, sid)
            response = app.task_control(None, {"active": False}, {"name": "П"}, tid)
            self.assertEqual(response["auto_submitted"], 1)
            submission = db.q1("SELECT * FROM submissions WHERE session_id=?", (sid,))
            self.assertEqual(submission["code"], "Вывод на основе наблюдений")
            self.assertTrue(json.loads(submission["results"])["manual_review"])
            self.assertEqual(app.session_state(None, {}, self.user, sid)["status"], "closed")

    def test_text_formats_persist_final_answer_and_grade(self):
        for task_format in ("document", "presentation"):
            with self.subTest(format=task_format):
                tid, sid = self.open(task_format)
                self.assertTrue(app.task_get(None, {}, {}, tid)["format_locked"])
                with self.assertRaises(app.HttpError):
                    app.task_update(None, {"title": "Задание", "format": "code"}, {}, tid)
                with self.assertRaises(app.HttpError):
                    app.session_submit(None, {"code": "  "}, self.user, sid)
                submitted = app.session_submit(None, {"code": "Итог"}, self.user, sid)
                self.assertTrue(submitted["manual_review"])
                self.assertEqual(submitted["cases"], [])
                app.submission_grade(None, {"grade": "5"}, {"name": "П"}, submitted["submission_id"])
                self.assertEqual(app.session_state(None, {}, self.user, sid)["submission"]["grade"], "5")

    def test_old_database_migration_is_repeatable(self):
        tid, sid = self.open("code")
        # Эмулируем прежнюю таблицу, сохраняя задание и открытую сессию.
        db.ex("ALTER TABLE tasks DROP COLUMN format")
        db.init()
        db.init()
        self.assertEqual(app.get_task(tid)["format"], "code")
        self.assertEqual(app.get_session_owned(self.user, sid)["task_id"], tid)

    def test_submit_code_runs_once_and_keeps_hidden_details_for_teacher(self):
        _, sid = self.open("code", tests=[{"input": "secret", "expected": "secret", "hidden": True}])
        with mock.patch.object(runner, "run_tests", wraps=runner.run_tests) as run:
            result = app.session_submit(None, {"code": "print(input())"}, self.user, sid)
        self.assertEqual(run.call_count, 1)
        self.assertEqual(result["passed"], 1)
        self.assertNotIn("expected", result["cases"][0])
        self.assertNotIn("input", result["cases"][0])
        self.assertNotIn("actual", result["cases"][0])
        sub = db.q1("SELECT results FROM submissions WHERE id=?", (result["submission_id"],))
        self.assertEqual(json.loads(sub["results"])["cases"][0]["expected"], "secret")

    def test_confirm_file_then_submit_immutable_snapshot(self):
        tid, sid = self.open("project", mode="free", rules={"understanding": "off"})
        reply = app.session_agent(None, {"message": "Создай сайт"}, self.user, sid)
        self.assertEqual(reply["files"], ["index.html"])
        reopened = app.student_open_session(None, {}, self.user, tid)
        self.assertEqual(reopened["messages"][-1]["event_id"], reply["event_id"])
        req = SimpleNamespace(command="POST", query={})
        app.session_change_file(req, {"path": "index.html", "event_id": reply["event_id"]},
                                self.user, sid, "apply-file")
        result = app.session_submit(None, {}, self.user, sid)
        app.session_change_file(req, {"path": "index.html", "content": "Новая версия"},
                                self.user, sid, "file")
        req.query = {"path": "index.html", "submission_id": result["submission_id"]}
        self.assertIn("<!doctype html>", app.session_read_file(req, {}, self.user, sid, "file")["content"])

    def test_project_run_python_nested_imports_and_standard_input(self):
        files = {
            "src/main.py": "from calc import add\nfrom config import N\nprint(add(int(input()), N))",
            "src/calc.py": "def add(a, b): return a + b",
            "config.py": "N = 3",
        }
        result = runner.run_project(files, "src/main.py", "7")
        self.assertEqual(result["exit_code"], 0, result["stderr"])
        self.assertEqual(result["stdout"].strip(), "10")

    @unittest.skipUnless(runner.find_cpp_compiler(), "Нет локального компилятора C++")
    def test_project_run_cpp_compiles_translation_units_and_root_headers(self):
        files = {
            "src/main.cpp": '#include <iostream>\n#include "api.h"\nint main(){std::cout << twice(21);}',
            "lib/twice.cc": '#include "api.h"\nint twice(int x){return 2*x;}',
            "api.h": "int twice(int x);",
            "program": "Результат компиляции не должен затереть файл проекта.",
        }
        result = runner.run_project(files, "src/main.cpp")
        self.assertEqual(result["exit_code"], 0, result["stderr"])
        self.assertEqual(result["stdout"], "42")

    def test_project_run_refuses_invalid_path(self):
        with self.assertRaises(ValueError):
            runner.run_project({"../bad.py": ""}, "../bad.py")

    def test_file_proposal_respects_current_mode_and_session(self):
        tid, sid = self.open("project", mode="free")
        req = SimpleNamespace(command="POST", query={})
        reply = app.session_agent(None, {"message": "Создай сайт"}, self.user, sid)
        proposal = {"event_id": reply["event_id"], "path": "index.html"}
        _, other = self.open("project", mode="free")
        with self.assertRaises(app.HttpError):
            app.session_change_file(req, proposal, self.user, other, "apply-file")
        db.ex("UPDATE tasks SET live_mode='hints' WHERE id=?", (tid,))
        with self.assertRaises(app.HttpError):
            app.session_change_file(req, proposal, self.user, sid, "apply-file")
        self.assertEqual(app.session_files(req, {}, self.user, sid)["files"], [])
        app.session_change_file(req, {"path": "index.html", "content": "Черновик"}, self.user, sid, "file")
        with self.assertRaises(app.HttpError) as denied:
            app.session_files(req, {}, {"id": 2, "role": "student"}, sid)
        self.assertEqual(denied.exception.status, 403)


if __name__ == "__main__":
    unittest.main()
