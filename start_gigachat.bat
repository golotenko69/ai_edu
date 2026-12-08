@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist "data\gigachat-venv\Scripts\gpt2giga.exe" (
    echo Не установлен прокси GigaChat. Инструкция — в README.md.
    pause
    exit /b 1
)
if not exist "data\gigachat.env" (
    echo Не найден файл настроек data\gigachat.env. Инструкция — в README.md.
    pause
    exit /b 1
)
echo Прокси GigaChat: http://127.0.0.1:8090/v1
"data\gigachat-venv\Scripts\gpt2giga.exe" --env-path "data\gigachat.env"
pause
