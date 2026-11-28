// Общий для всех страниц: адрес API, хранение входа и запросы к серверу.
const API_URL = "http://localhost:3000/api";
const AUTH_KEY = "citypuzzle-auth";

let auth = null; // { token, user }

try {
    const raw = localStorage.getItem(AUTH_KEY);
    const saved = raw ? JSON.parse(raw) : null;

    if (saved && typeof saved.token === "string" && saved.user) {
        auth = saved;
    }

    // Старый способ хранения входа (без токена) больше не используется
    sessionStorage.removeItem("cityroutes-user");
} catch {
    auth = null;
}

function getUser() {
    return auth ? auth.user : null;
}

function setAuth(value) {
    auth = value;

    try {
        if (value) {
            localStorage.setItem(AUTH_KEY, JSON.stringify(value));
        } else {
            localStorage.removeItem(AUTH_KEY);
        }
    } catch {
        // хранилище недоступно — вход будет действовать до закрытия вкладки
    }

    document.dispatchEvent(new Event("auth-changed"));
}

// Запрос к API с токеном. Возвращает { ok, status, data }.
// Если сервер ответил 401, вход сбрасывается.
async function apiRequest(path, { method = "GET", body } = {}) {
    const headers = {};

    if (auth) headers.Authorization = `Bearer ${auth.token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";

    const response = await fetch(`${API_URL}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
    });

    let data = {};
    try {
        data = await response.json();
    } catch {
        // пустой или не JSON-ответ
    }

    if (response.status === 401 && auth) {
        setAuth(null);
    }

    return { ok: response.ok, status: response.status, data };
}

function networkErrorMessage(error) {
    return error.message === "Failed to fetch"
        ? "Не удалось связаться с сервером. Проверь, запущен ли backend."
        : error.message;
}

// Сохранить обновлённые данные пользователя (например, новое имя) без перезагрузки страницы
function updateStoredUser(user) {
    if (!auth) return;

    auth = { ...auth, user };

    try {
        localStorage.setItem(AUTH_KEY, JSON.stringify(auth));
    } catch {
        // хранилище недоступно
    }
}

// Короткий помощник для создания элементов
function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
}

// Шапка для внутренних страниц (маршрут, профиль): вход/выход, ссылка на профиль
function renderPageHeader() {
    const actions = document.getElementById("header-actions");
    const user = getUser();
    const nodes = [];

    if (user) {
        const greeting = el("a", "user-greeting", `Привет, ${user.username}!`);
        greeting.href = "profile.html";
        greeting.title = "Личный кабинет";

        const logout = el("button", "auth-button", "Выйти");
        logout.type = "button";
        logout.addEventListener("click", async () => {
            try {
                await apiRequest("/auth/logout", { method: "POST" });
            } catch {
                // сервер недоступен — выходим на этой стороне
            }

            setAuth(null);
        });

        nodes.push(greeting);

        if (user.role === "moderator") {
            const moderation = el("a", "auth-button", "Модерация");
            moderation.href = "moderation.html";
            nodes.push(moderation);
        }

        if (user.role !== "moderator") {
            const add = el("a", "auth-button", "Предложить маршрут");
            add.href = "new-route.html";
            nodes.push(add);
        }

        nodes.push(logout);
    } else {
        const here = location.pathname.split("/").pop() + location.search;
        const login = el("a", "auth-button", "Войти");
        login.href = `index.html?auth=login&next=${encodeURIComponent(here)}`;
        nodes.push(login);
    }

    const all = el("a", "header-button", "Все маршруты");
    all.href = "index.html#routes";
    nodes.push(all);

    actions.replaceChildren(...nodes);
}

// Роль и имя могли измениться на сервере (например, назначили модератора) —
// при открытии страницы сверяем сохранённого пользователя с серверным.
if (auth) {
    apiRequest("/auth/me").then((result) => {
        if (
            result.ok && result.data.user && auth &&
            JSON.stringify(result.data.user) !== JSON.stringify(auth.user)
        ) {
            setAuth({ token: auth.token, user: result.data.user });
        }
    }).catch(() => {
        // сервер недоступен — остаёмся с сохранёнными данными
    });
}

// Подпись к числу оценок: 1 оценка, 2 оценки, 5 оценок
function pluralRatings(n) {
    const mod10 = n % 10;
    const mod100 = n % 100;

    if (mod10 === 1 && mod100 !== 11) return `${n} оценка`;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} оценки`;
    return `${n} оценок`;
}

// Рейтинг маршрута: средняя оценка пользователей, а пока их нет — рейтинг мест в 2ГИС
function ratingText(route) {
    if (route.rating === null) return "★ нет оценок";

    return route.ratingSource === "users"
        ? `★ ${route.rating.toFixed(1)} · ${pluralRatings(route.userRatingsCount)}`
        : `★ ${route.rating.toFixed(1)} · 2ГИС`;
}
