// Запускает Python-модель рекомендаций (backend/ml/recommender.py) сам:
// при старте сервера, раз в полчаса и через несколько секунд после оценки, избранного,
// выбора интересов или публикации маршрута. Если Python не найден, сайт продолжает работать
// на запасном алгоритме (блок 6.2) — ничего вручную запускать не обязательно.
const { spawn } = require("child_process");
const path = require("path");

const BACKEND_DIR = path.join(__dirname, "..");
const SCRIPT = path.join("ml", "recommender.py");
const PYTHON = process.env.PYTHON_BIN || (process.platform === "win32" ? "python" : "python3");
const QUIET_MS = 15000;                       // ждём, пока пользователь закончит оценивать
const INTERVAL_MS = 30 * 60 * 1000;

let disabled = process.env.ML_DISABLED === "1";
let running = false;
let again = false;
let timer = null;

function run() {
    if (disabled) return;

    if (running) {
        again = true;
        return;
    }

    running = true;
    let output = "";
    const child = spawn(PYTHON, [SCRIPT], { cwd: BACKEND_DIR });

    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));

    child.on("error", () => {
        running = false;
        disabled = true;
        console.log(`ML: Python («${PYTHON}») не найден — работают рекомендации без ML. ` +
            "Запусти сервер из терминала, где работает команда python, или задай PYTHON_BIN.");
    });

    child.on("close", (code) => {
        if (disabled) return;
        running = false;
        const lines = output.trim().split("\n");

        if (code === 0) {
            console.log(`ML: ${lines[lines.length - 1]}`);
        } else {
            console.log(`ML: скрипт завершился с ошибкой (код ${code}):\n${output.trim().slice(-600)}`);
        }

        if (again) {
            again = false;
            schedule();
        }
    });
}

// Пересчитать через QUIET_MS после последнего действия пользователя
function schedule(delay = QUIET_MS) {
    if (disabled) return;
    clearTimeout(timer);
    timer = setTimeout(run, delay);
}

function start() {
    if (disabled) return;
    schedule(3000);
    setInterval(run, INTERVAL_MS);
}

module.exports = { start, schedule };
