"""Запуск платформы «G-Mentor»: python run.py [--host 0.0.0.0] [--port 8000]"""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from server import app  # noqa: E402

if __name__ == "__main__":
    p = argparse.ArgumentParser(description="G-Mentor — локальный агент и уроки")
    p.add_argument("--host", default="127.0.0.1",
                   help="127.0.0.1 — только этот ПК; 0.0.0.0 — доступ компьютерам класса по сети")
    p.add_argument("--port", type=int, default=8000)
    p.add_argument("--cert", help="Сертификат HTTPS в формате PEM для работы в классе")
    p.add_argument("--key", help="Закрытый ключ HTTPS в формате PEM")
    p.add_argument("--set-password", metavar="ЛОГИН", help="Сменить пароль локальной учётной записи и выйти")
    a = p.parse_args()
    if a.set_password:
        import getpass
        from server import auth, db, seed
        db.init()
        seed.seed_if_empty()
        user = db.q1("SELECT id FROM users WHERE login=?", (a.set_password,))
        if not user:
            p.error("Пользователь не найден")
        password = getpass.getpass("Новый пароль: ")
        if len(password) < 10 or password != getpass.getpass("Повторите пароль: "):
            p.error("Пароли должны совпадать и содержать не менее 10 символов")
        with db.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            db.ex("UPDATE users SET password_hash=? WHERE id=?", (auth.hash_password(password), user["id"]))
            db.ex("DELETE FROM tokens WHERE user_id=?", (user["id"],))
        print("Пароль изменён, прежние сеансы входа завершены.")
    else:
        if bool(a.cert) != bool(a.key):
            p.error("Укажите вместе --cert и --key")
        app.run(a.host, a.port, cert=a.cert, key=a.key)
