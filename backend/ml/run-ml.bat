@echo off
rem Пересчёт ML-рекомендаций CityPuzzle. Запускай вручную или по расписанию (Планировщик заданий Windows).
cd /d "%~dp0.."
python ml\recommender.py
