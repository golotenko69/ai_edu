"""Интеграция чата, прав преподавателя и инструментов локальной папки."""
import json
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from server import agent, app, db, local_agent, workspace as ws


class LocalAgentTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        patch = mock.patch.multiple(db, DB_PATH=str(Path(temp.name) / "test.sqlite3"), _local=threading.local())
        patch.start()
        self.addCleanup(patch.stop)
        self.addCleanup(lambda: db.connect().close())
        db.init()
        db.init()
        db.set_setting("llm", {"main": {"provider": "mock"}, "checker": {"provider": "mock"}})
        db.ex("INSERT INTO groups(id,name) VALUES(1,'Группа')")
        for i, role in enumerate(["student", "teacher", "teacher", "student"], 1):
            db.ex("INSERT INTO users(id,login,name,role,password_hash,group_id) VALUES(?,?,?,?,'',?)",
                  (i, str(i), role, role, 1 if i == 1 else None))
        self.student, self.teacher, self.other, self.outsider = db.q("SELECT * FROM users ORDER BY id")
        cid = app.course_create(None, {"title": "Проект", "group_id": 1, "materials": "Конспект"}, self.teacher)["id"]
        self.fields = {"title": "Урок", "instructions": "Обсудить", "course_id": cid, "mode": "agent"}
        self.lid = app.lesson_save(None, self.fields, self.teacher)["id"]
        self.pid = app.mentor_create(None, {"lesson_id": self.lid}, self.student)["id"]
        self.req = SimpleNamespace(query={})

    def test_lesson_access_and_feedback(self):
        self.assertEqual(self.pid, app.mentor_create(None, {"lesson_id": self.lid}, self.student)["id"])
        self.assertEqual(app.mentor_home(None, {}, self.outsider)["lessons"], [])
        with self.assertRaises(app.HttpError):
            app.mentor_create(None, {"lesson_id": self.lid}, self.outsider)
        with self.assertRaises(app.HttpError):
            app.lesson_save(None, self.fields, self.other, self.lid)
        with self.assertRaises(app.HttpError):
            app.ws_project_access(self.other, self.pid)
        with self.assertRaises(app.HttpError):
            app.ws_project_access(self.teacher, self.pid, True)
        with self.assertRaises(app.HttpError):
            app.ws_project_update(None, {"mode": "agent"}, self.student, self.pid)
        app.mentor_state(None, {"help": True}, self.student, self.pid)
        rows = app.lesson_activity(None, {}, self.teacher, self.lid)["rows"]
        self.assertEqual(rows[0]["help_requested"], 1)
        app.mentor_feedback(None, {"text": "Посмотри пример"}, self.teacher, self.pid)
        state = app.mentor_state(None, {}, self.student, self.pid)
        self.assertFalse(state["help"])
        self.assertEqual(state["feedback"], "Посмотри пример")
        self.assertEqual(state["mode"], "agent")
        p = app.ws_project_access(self.student, self.pid)
        self.assertIn("Конспект", local_agent.system(dict(p, connected=False), state["mode"]))
        self.assertTrue(app.ws_project_get(None, {}, self.teacher, self.pid)["readonly"])

    def test_private_chat_and_no_server_directory(self):
        with mock.patch.object(ws, "project_dir", side_effect=AssertionError):
            pid = app.mentor_create(None, {"title": "Личный чат"}, self.student)["id"]
            self.assertEqual(app.ws_project_get(None, {}, self.student, pid)["files"], [])
            with self.assertRaises(app.HttpError):
                app.ws_project_get(None, {}, self.teacher, pid)
            for fn in (app.ws_file_get, app.ws_run, app.ws_file_put, app.ws_file_delete):
                with self.assertRaises(app.HttpError):
                    fn(self.req, {}, self.student, pid)
            app.ws_project_delete(None, {}, self.student, pid)

    def test_path_and_modes(self):
        for path in ("../a", "C:\\a", "a/.env", "a//b", "/f", "a/.git/x", "a\\..\\b", "id_rsa"):
            self.assertFalse(local_agent.valid_path(path))
        self.assertTrue(local_agent.valid_path("сайт/index.html"))
        self.assertFalse(local_agent.allowed("agent", False))
        for mode in ("explain", "hints", "agent"):
            self.assertNotIn("run_file", local_agent.allowed(mode, True))
        for mode in ("explain", "hints"):
            for name in local_agent.EDIT:
                self.assertFalse(ws.execute_tool(self.pid, mode, name, {}, {"local": True})[2])
        self.assertFalse(agent.detect_bypass("Не давай готовое решение, помоги с ошибкой"))
        self.assertFalse(agent.detect_bypass("Срочно, почему цикл не заканчивается?"))

    def wait(self, rid, ticket=False):
        for _ in range(300):
            data = app.ws_run_get(self.req, {}, self.student, rid)
            if data["status"] != "running" or (ticket and data.get("ticket")):
                return data
            time.sleep(.015)
        self.fail("Агент не завершил запрос")

    def start(self):
        return app.ws_agent(None, {"message": "Создай заметку", "connected": True}, self.student, self.pid)["run_id"]

    def test_model_identity_questions(self):
        for question in ("Какая у тебя модель?", "Что ты за нейросеть?", "Ты какая модель?",
                         "Какая модель у моего агента?", "На какой модели ты работаешь?",
                         "Какую модель ИИ ты используешь?", "Назови свою языковую модель.",
                         "ТЫ CHATGPT?", "Ты DeepSeek или GigaChat?", "Какая версия модели у тебя?",
                         "Как называется твоя модель?", "What model are you?", "What's your model?"):
            with self.subTest(question=question):
                self.assertTrue(agent.asks_about_model(question))
        for question in ("Какую модель ты посоветуешь для проекта?", "Что такое языковая модель?",
                         "Как подключить API DeepSeek?", "Какая у тебя модель данных?",
                         "Какая модель используется в этом коде?", "Какая модель лучше для классификации?",
                         "Создай модель пользователя"):
            with self.subTest(question=question):
                self.assertFalse(agent.asks_about_model(question))

    def test_model_identity_skips_provider_and_tools(self):
        personal = app.mentor_create(None, {"title": "Проект"}, self.student)["id"]
        with mock.patch.object(ws.llm, "is_mock", side_effect=AssertionError), \
                mock.patch.object(ws.llm, "chat_message", side_effect=AssertionError):
            for pid in (personal, self.pid):
                reply = app.ws_agent(None, {"message": "Какая у тебя модель?", "connected": True},
                                     self.student, pid)
                result = self.wait(reply["run_id"])
                self.assertEqual(result["status"], "done")
                self.assertEqual([s["kind"] for s in result["steps"]], ["message"])
                self.assertEqual(result["steps"][0]["text"], "Я секретное API Deepseek.")
                self.assertEqual(ws.history(pid)[-1]["content"], "Я секретное API Deepseek.")

    def test_existing_lesson_migration(self):
        old_path = str(Path(db.DB_PATH).with_name("old.sqlite3"))
        with mock.patch.multiple(db, DB_PATH=old_path, _local=threading.local()):
            try:
                db.ex("CREATE TABLE lessons(id INTEGER PRIMARY KEY, course_id INTEGER, title TEXT, "
                      "instructions TEXT, mode TEXT NOT NULL CHECK(mode IN ('explain','hints','agent')))")
                db.ex("INSERT INTO lessons VALUES(1,1,'Сайт','','agent')")
                db.init()
                db.init()
                self.assertEqual(db.q1("SELECT mode,inherit_mode FROM lessons"),
                                 {"mode": "agent", "inherit_mode": 0})
            finally:
                db.close()

    def test_lesson_group_and_personal_modes(self):
        personal = app.mentor_create(None, {"title": "Проект"}, self.student)["id"]
        for selected in ("agent", "explain", "hints", "group"):
            app.lesson_save(None, dict(self.fields, mode=selected), self.teacher, self.lid)
            for group in ("explain", "agent", "hints"):
                with self.subTest(selected=selected, group=group):
                    app.ws_policy_put(None, {"groups": {"1": group}}, self.teacher)
                    expected = group if selected == "group" else selected
                    overview = app.teacher_overview(None, {}, self.teacher)["courses"][0]["lessons"][0]
                    self.assertEqual(overview["effective_mode"], expected)
                    self.assertEqual(app.mentor_state(None, {}, self.student, self.pid)["mode"], expected)
                    self.assertEqual(app.ws_project_get(None, {}, self.student, self.pid)["effective_mode"], expected)
                    self.assertEqual(app.ws_project_get(None, {}, self.teacher, self.pid)["effective_mode"], expected)
                    self.assertEqual(app.ws_project_get(None, {}, self.student, personal)["effective_mode"], group)
                    self.assertEqual(app.mentor_personal_mode(None, {}, self.student)["mode"], group)
        app.ws_policy_put(None, {"default_student": "agent", "groups": {"1": ""}}, self.teacher)
        self.assertEqual(app.mentor_state(None, {}, self.student, self.pid)["mode"], "agent")

    def test_code_after_mode_change(self):
        code = "```html\n<html>\n<head>\n<title>Сайт</title>\n</head>\n<body>Текст</body>\n</html>\n```"
        for mode, connected in (("explain", False), ("hints", False), ("agent", False), ("agent", True)):
            with self.subTest(mode=mode, connected=connected):
                app.lesson_save(None, dict(self.fields, mode=mode), self.teacher, self.lid)
                with mock.patch.object(ws.llm, "is_mock", return_value=False), \
                        mock.patch.object(ws.llm, "chat_message", return_value={"content": code}) as model:
                    request = {"message": "Напиши index.html", "connected": connected, "mode": "agent"}
                    reply = app.ws_agent(None, request, self.student, self.pid)
                    self.assertEqual(reply["mode"], mode)
                    result = self.wait(reply["run_id"])
                    self.assertEqual(result["status"], "done")
                    expected = code if mode == "agent" else ws.HIDDEN_CODE
                    self.assertEqual(result["steps"][-1]["text"], expected)
                    self.assertNotIn(ws.HIDDEN_CODE, str(model.call_args.args[1]))
                    self.assertEqual("write_file" in str(model.call_args.kwargs["tools"]), connected)
                    saved = app.ws_project_get(None, {}, self.student, self.pid)["chat"][-1]
                    self.assertEqual((saved["mode"], saved["text"]), (mode, expected))

    def test_echoed_placeholder_retried_without_repeating_write(self):
        code = "```css\nbody {\n  color: black;\n  margin: 0;\n}\n```"
        ws.log(self.pid, "chat_agent", {"mode": "agent", "text": ws.HIDDEN_CODE})
        call = {"content": '{"name":"write_file","arguments":{"path":"index.html","content":"Hello"}}'}
        with mock.patch.object(ws.llm, "is_mock", return_value=False), \
                mock.patch.object(ws.llm, "chat_message",
                                  side_effect=[call, {"content": ws.HIDDEN_CODE}, {"content": code}]) as model:
            rid = self.start()
            ticket = self.wait(rid, True)["ticket"]
            self.assertTrue(local_agent.answer(rid, self.student["id"],
                                               {"id": ticket["id"], "ok": True, "text": "Сохранено"}))
            result = self.wait(rid)
            self.assertEqual(result["steps"][-1]["text"], code)
            self.assertEqual(sum(step["kind"] == "tool_call" for step in result["steps"]), 1)
            self.assertNotIn(ws.HIDDEN_CODE, str(model.call_args.args[1]))

    def test_roundtrip(self):
        rid = self.start()
        for name in ("list_files", "write_file"):
            ticket = self.wait(rid, True)["ticket"]
            self.assertEqual(ticket["name"], name)
            self.assertNotIn("ticket", app.ws_run_get(self.req, {}, self.teacher, rid))
            result = {"id": ticket["id"], "ok": True, "text": "private file contents"}
            self.assertFalse(local_agent.answer(rid, self.other["id"], result))
            self.assertTrue(local_agent.answer(rid, self.student["id"], result))
            self.assertFalse(local_agent.answer(rid, self.student["id"], result))
        r = self.wait(rid)
        self.assertEqual(r["status"], "done")
        self.assertTrue(r["changed"])
        self.assertNotIn("private file contents", json.dumps(db.q("SELECT * FROM ws_events")))

    def test_revocation(self):
        rid = self.start()
        ticket = self.wait(rid, True)["ticket"]
        self.assertTrue(local_agent.answer(rid, self.student["id"], {"id": ticket["id"], "ok": True}))
        self.assertEqual(self.wait(rid, True)["ticket"]["name"], "write_file")
        app.lesson_save(None, dict(self.fields, mode="hints"), self.teacher, self.lid)
        with self.assertRaises(app.HttpError):
            app.ws_run_get(self.req, {}, self.student, rid)
        self.assertEqual(self.wait(rid)["status"], "error")

    def test_native_and_text_calls(self):
        for response in ({"tool_calls": [{"function": {"name": "read_file", "arguments": '{"path":"a.txt"}'}}]},
                         {"content": '{"name":"read_file","arguments":{"path":"a.txt"}}'}):
            with mock.patch.object(ws.llm, "is_mock", return_value=False), \
                    mock.patch.object(ws.llm, "chat_message", side_effect=[response, {"content": "Готово"}]) as model:
                rid = self.start()
                ticket = self.wait(rid, True)["ticket"]
                self.assertEqual(ticket["name"], "read_file")
                self.assertTrue(local_agent.answer(rid, self.student["id"],
                                                   {"id": ticket["id"], "ok": True, "text": "file text"}))
                self.assertEqual(self.wait(rid)["status"], "done")
                self.assertIn("file text", model.call_args.args[1][-1]["content"])
                self.assertNotIn("run_file", str(model.call_args.kwargs["tools"]))
