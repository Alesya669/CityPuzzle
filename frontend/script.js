
// Маршруты загружаются с сервера (только одобренные модератором)
let routes = [];
let forYouRoutes = [];

const routeGrid = document.getElementById("route-grid");
const searchInput = document.getElementById("search-input");
const durationFilter = document.getElementById("duration-filter");
const sortSelect = document.getElementById("sort-select");
const resultsMessage = document.getElementById("results-message");
const favoritesFilter = document.getElementById("favorites-filter");
const favoritesOnly = document.getElementById("favorites-only");
const forYouSection = document.getElementById("for-you");
const forYouGrid = document.getElementById("foryou-grid");
const forYouNote = document.getElementById("for-you-note");

function getDurationLabel(minutes) {
    if (minutes < 60) {
        return `${minutes} мин`;
    }

    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;

    if (remainingMinutes === 0) {
        return `${hours} ч`;
    }

    return `${hours} ч ${remainingMinutes} мин`;
}

function updateFavoriteButton(button, isFavorite) {
    button.textContent = isFavorite ? "♥" : "♡";
    button.classList.toggle("active", isFavorite);
    button.setAttribute("aria-pressed", String(isFavorite));
    button.setAttribute(
        "aria-label",
        isFavorite ? "Убрать из избранного" : "Добавить в избранное"
    );
    button.title = button.getAttribute("aria-label");
}

async function toggleFavorite(route, button) {
    if (!getUser()) {
        openAuthModal("login");
        registerMessage.textContent = "Войди, чтобы добавлять маршруты в избранное.";
        return;
    }

    button.disabled = true;

    try {
        const result = await apiRequest(`/routes/${route.id}/favorite`, {
            method: route.isFavorite ? "DELETE" : "PUT"
        });

        if (result.ok) {
            // Один и тот же маршрут может быть в каталоге и в рекомендациях — обновляем везде
            for (const list of [routes, forYouRoutes]) {
                for (const item of list) {
                    if (item.id === route.id) item.isFavorite = result.data.isFavorite;
                }
            }

            document.querySelectorAll(`.fav-button[data-route-id="${route.id}"]`)
                .forEach((other) => updateFavoriteButton(other, result.data.isFavorite));

            if (favoritesOnly.checked) filterRoutes();

            // Избранное влияет на рекомендации
            loadRecommendations();
        }
    } catch (error) {
        resultsMessage.textContent = networkErrorMessage(error);
    } finally {
        button.disabled = false;
    }
}

function createRouteCard(route) {
    const article = document.createElement("article");
    article.className = "route-card";

    const link = document.createElement("a");
    link.className = "route-card-link";
    link.href = `route.html?id=${route.id}`;

    const imageWrapper = document.createElement("div");
    imageWrapper.className = "route-image";

    const image = document.createElement("img");
    image.alt = route.title;
    image.loading = "lazy";

    image.addEventListener("error", () => {
        imageWrapper.classList.add("image-fallback");
        image.style.display = "none";
    });

    if (route.image) {
        image.src = route.image;
    } else {
        imageWrapper.classList.add("image-fallback");
        image.style.display = "none";
    }

    const category = document.createElement("span");
    category.className = "route-category";
    category.textContent = route.category;

    imageWrapper.append(image, category);

    const body = document.createElement("div");
    body.className = "route-body";

    const location = document.createElement("p");
    location.className = "route-location";
    location.textContent = `⌖ ${route.city} · ${route.pointsCount} точек`;

    const title = document.createElement("h3");
    title.className = "route-title";
    title.textContent = route.title;

    const description = document.createElement("p");
    description.className = "route-description";
    description.textContent = route.description;

    const meta = document.createElement("div");
    meta.className = "route-meta";

    const duration = document.createElement("span");
    duration.textContent = `◷ ${getDurationLabel(route.duration)}`;

    const distance = document.createElement("span");
    distance.textContent = route.distance === null ? `${route.pointsCount} мест` : `↗ ${route.distance} км`;

    const rating = document.createElement("span");
    rating.className = "route-rating";
    rating.textContent = ratingText(route);
    rating.title = route.ratingSource === "users"
        ? "Средняя оценка пользователей: сумма оценок / число оценок"
        : "Пока нет оценок пользователей — показан рейтинг мест по данным 2ГИС";

    meta.append(duration, distance, rating);
    body.append(location, title, description);

    if (route.reasonText) {
        const reason = document.createElement("p");
        reason.className = "route-reason";
        reason.textContent = route.reasonText;
        body.append(reason);
    }

    body.append(meta);
    link.append(imageWrapper, body);

    const favoriteButton = document.createElement("button");
    favoriteButton.type = "button";
    favoriteButton.className = "fav-button";
    favoriteButton.dataset.routeId = String(route.id);
    updateFavoriteButton(favoriteButton, route.isFavorite);

    favoriteButton.addEventListener("click", () => toggleFavorite(route, favoriteButton));

    // Модератор только просматривает маршруты: избранное ему недоступно
    const viewer = getUser();
    if (viewer && viewer.role === "moderator") {
        article.append(link);
    } else {
        article.append(link, favoriteButton);
    }

    return article;
}

function filterRoutes() {
    const query = searchInput.value.trim().toLocaleLowerCase("ru");
    const duration = durationFilter.value;

    let filteredRoutes = routes.filter((route) => {
        const searchableText = [
            route.title,
            route.city,
            route.category,
            route.description
        ].join(" ").toLocaleLowerCase("ru");

        const matchesSearch = searchableText.includes(query);

        let matchesDuration = true;

        if (duration === "short") {
            matchesDuration = route.duration < 60;
        } else if (duration === "medium") {
            matchesDuration = route.duration >= 60 && route.duration <= 120;
        } else if (duration === "long") {
            matchesDuration = route.duration > 120;
        }

        const matchesFavorite = !favoritesOnly.checked || route.isFavorite;

        return matchesSearch && matchesDuration && matchesFavorite;
    });

    if (sortSelect.value === "rating") {
        filteredRoutes.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
    } else if (sortSelect.value === "duration") {
        filteredRoutes.sort((a, b) => a.duration - b.duration);
    } else {
        filteredRoutes.sort((a, b) => b.popularity - a.popularity);
    }

    renderRoutes(filteredRoutes);
}

function renderRoutes(routesToRender) {
    routeGrid.replaceChildren();

    if (routesToRender.length === 0) {
        const emptyMessage = document.createElement("div");
        emptyMessage.className = "no-results";
        emptyMessage.textContent = favoritesOnly.checked
            ? "В избранном пока пусто. Нажми ♡ на карточке маршрута."
            : "Маршруты не найдены. Попробуй изменить поисковый запрос или фильтры.";

        routeGrid.append(emptyMessage);
        resultsMessage.textContent = "Найдено маршрутов: 0";
        return;
    }

    const cards = routesToRender.map(createRouteCard);
    routeGrid.append(...cards);

    resultsMessage.textContent =
        `Найдено маршрутов: ${routesToRender.length}`;
}

searchInput.addEventListener("input", filterRoutes);
durationFilter.addEventListener("change", filterRoutes);
sortSelect.addEventListener("change", filterRoutes);
favoritesOnly.addEventListener("change", filterRoutes);

function renderBlock(grid, list) {
    grid.replaceChildren(...list.map(createRouteCard));
}

function reasonText(route) {
    const because = (route.because || []).join(", ");

    if (route.reason === "similar" && because) return `Потому что вам понравилось: ${because}`;
    if (route.reason === "content" && because) return `Похоже на то, что вам нравится: ${because}`;
    if (route.reason === "interest") return "Подходит под ваши интересы";
    return "Популярно среди пользователей";
}

async function loadRecommendations() {
    try {
        const viewer = getUser();

        if (!viewer || viewer.role === "moderator") {
            forYouRoutes = [];
            forYouSection.hidden = true;
            return;
        }

        const personal = await apiRequest("/recommendations/for-you?limit=3");

        if (!personal.ok) {
            forYouSection.hidden = true;
            return;
        }

        forYouRoutes = personal.data.routes.map((route) => ({
            ...route,
            reasonText: reasonText(route)
        }));

        forYouNote.textContent = personal.data.personalized > 0
            ? (personal.data.engine === "ml"
                ? "Подборка рассчитана рекомендательной моделью по твоим оценкам, избранному, просмотрам и интересам."
                : "Маршруты, которые нравятся людям со схожими интересами.")
            : personal.data.hasLikes
                ? "Пока мало данных, чтобы подобрать маршруты под твои вкусы, — показываем популярное. Оценивай и сохраняй маршруты, и подборка станет точнее."
                : "Оцени несколько маршрутов (4–5 ★) или добавь их в избранное — и мы подберём прогулки по твоим интересам. Пока — популярное.";

        forYouSection.hidden = forYouRoutes.length === 0;
        renderBlock(forYouGrid, forYouRoutes);
    } catch {
        // рекомендации — дополнение к каталогу, ошибки в них не должны мешать странице
    }
}

async function loadRoutes() {
    resultsMessage.textContent = "Загружаем маршруты...";

    try {
        const result = await apiRequest("/routes");

        if (!result.ok) {
            throw new Error(result.data.error || "Не удалось загрузить маршруты");
        }

        routes = result.data.routes;
        filterRoutes();
        loadRecommendations();
    } catch (error) {
        routeGrid.replaceChildren();
        resultsMessage.textContent = networkErrorMessage(error);
    }
}



const registerOverlay = document.getElementById("register-overlay");
const openRegisterButton = document.getElementById("open-register");
const openLoginButton = document.getElementById("open-login");
const closeRegisterButton = document.getElementById("close-register");

const registerForm = document.getElementById("register-form");
const registerMessage = document.getElementById("register-message");
const authTitle = document.getElementById("auth-title");
const authEyebrow = document.getElementById("auth-eyebrow");
const authDescription = document.getElementById("auth-description");
const authSubmit = document.getElementById("auth-submit");
const usernameField = document.getElementById("username-field");
const usernameInput = document.getElementById("register-username");
const emailInput = document.getElementById("register-email");
const passwordInput = document.getElementById("register-password");
const authSwitch = document.getElementById("auth-switch");
const switchToLoginButton = document.getElementById("switch-to-login");
const headerActions = document.getElementById("header-actions");

let authMode = "register";

function openAuthModal(mode) {
    authMode = mode;
    registerOverlay.hidden = false;
    registerMessage.textContent = "";
    registerForm.reset();

    const isLogin = mode === "login";

    authTitle.textContent = isLogin ? "С возвращением!" : "Создай аккаунт";
    authEyebrow.textContent = isLogin ? "РАДЫ ТЕБЯ ВИДЕТЬ" : "ПРИСОЕДИНЯЙСЯ К НАМ";

    authDescription.textContent = isLogin
        ? "Войди, чтобы продолжить свои прогулки."
        : "Сохраняй любимые маршруты и делись своими прогулками.";

    authSubmit.textContent = isLogin ? "Войти" : "Зарегистрироваться";
    usernameField.hidden = isLogin;
    usernameInput.required = !isLogin;

    passwordInput.autocomplete = isLogin ? "current-password" : "new-password";

    authSwitch.innerHTML = isLogin
        ? 'Ещё нет аккаунта? <button type="button" id="switch-to-register">Зарегистрироваться</button>'
        : 'Уже есть аккаунт? <button type="button" id="switch-to-login">Войти</button>';

    document.getElementById("switch-to-login")?.addEventListener("click", () => {
        openAuthModal("login");
    });

    document.getElementById("switch-to-register")?.addEventListener("click", () => {
        openAuthModal("register");
    });

    emailInput.focus();
}

function renderHeader() {
    headerActions.replaceChildren();

    const currentUser = getUser();

    favoritesFilter.hidden = !currentUser;
    if (!currentUser) favoritesOnly.checked = false;

    if (currentUser) {
        const greeting = document.createElement("a");
        greeting.className = "user-greeting";
        greeting.href = "profile.html";
        greeting.title = "Личный кабинет";
        greeting.textContent = `Привет, ${currentUser.username}!`;

        const logoutButton = document.createElement("button");
        logoutButton.type = "button";
        logoutButton.className = "auth-button";
        logoutButton.textContent = "Выйти";

        logoutButton.addEventListener("click", async () => {
            try {
                await apiRequest("/auth/logout", { method: "POST" });
            } catch {
                // сервер недоступен — всё равно выходим на этой стороне
            }

            setAuth(null);
        });

        const links = [];

        if (currentUser.role === "moderator") {
            const moderation = document.createElement("a");
            moderation.className = "auth-button";
            moderation.href = "moderation.html";
            moderation.textContent = "Модерация";
            links.push(moderation);
        }

        // Модератор только просматривает и проверяет маршруты, свои он не предлагает
        if (currentUser.role !== "moderator") {
            const addRoute = document.createElement("a");
            addRoute.className = "auth-button";
            addRoute.href = "new-route.html";
            addRoute.textContent = "Предложить маршрут";
            links.push(addRoute);
        }

        headerActions.append(greeting, ...links, logoutButton);
    } else {
        const loginButton = document.createElement("button");
        loginButton.type = "button";
        loginButton.className = "auth-button";
        loginButton.textContent = "Войти";
        loginButton.addEventListener("click", () => openAuthModal("login"));

        const registerButton = document.createElement("button");
        registerButton.type = "button";
        registerButton.className = "auth-button";
        registerButton.textContent = "Регистрация";
        registerButton.addEventListener("click", () => openAuthModal("register"));

        headerActions.append(loginButton, registerButton);
    }

    const routesLink = document.createElement("a");
    routesLink.href = "#routes";
    routesLink.className = "header-button";
    routesLink.textContent = "Найти прогулку";
    headerActions.append(routesLink);
}

openRegisterButton.addEventListener("click", () => openAuthModal("register"));
openLoginButton.addEventListener("click", () => openAuthModal("login"));

closeRegisterButton.addEventListener("click", () => {
    registerOverlay.hidden = true;
});

registerOverlay.addEventListener("click", (event) => {
    if (event.target === registerOverlay) {
        registerOverlay.hidden = true;
    }
});

document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
        registerOverlay.hidden = true;
    }
});

registerForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    const email = emailInput.value.trim();
    const password = passwordInput.value;

    const userData = authMode === "register"
        ? {
            username: usernameInput.value.trim(),
            email,
            password
        }
        : {
            email,
            password
        };

    authSubmit.disabled = true;
    registerMessage.textContent = authMode === "login"
        ? "Выполняем вход..."
        : "Регистрируем аккаунт...";

    try {
        const result = await apiRequest(
            authMode === "login" ? "/auth/login" : "/auth/register",
            { method: "POST", body: userData }
        );

        if (!result.ok) {
            throw new Error(result.data.error || "Не удалось выполнить запрос");
        }

        if (authMode === "register") {
            registerMessage.textContent =
                `Аккаунт создан! Добро пожаловать, ${result.data.user.username}. Теперь войди в аккаунт.`;

            registerForm.reset();
            return;
        }

        registerOverlay.hidden = true;
        setAuth({ token: result.data.token, user: result.data.user });

        // Вернуться на страницу маршрута, откуда пришёл пользователь
        const next = new URLSearchParams(location.search).get("next");

        if (next && /^(route\.html\?id=\d+|profile\.html|new-route\.html|moderation\.html)$/.test(next)) {
            location.href = next;
        }
    } catch (error) {
        registerMessage.textContent = networkErrorMessage(error);
    } finally {
        authSubmit.disabled = false;
    }
});

document.addEventListener("auth-changed", () => {
    renderHeader();
    loadRoutes();
});

renderHeader();
loadRoutes();

// Ссылка вида index.html?auth=login сразу открывает окно входа
if (new URLSearchParams(location.search).get("auth") === "login" && !getUser()) {
    openAuthModal("login");
}
