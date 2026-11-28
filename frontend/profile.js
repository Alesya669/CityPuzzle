const content = document.getElementById("profile-content");

const STATUS_LABELS = {
    pending: "На модерации",
    approved: "Одобрен",
    rejected: "Отклонён"
};

const TABS = [
    { id: "favorites", label: "Избранное" },
    { id: "routes", label: "Мои маршруты" },
    { id: "ratings", label: "Мои оценки" },
    { id: "reviews", label: "Мои отзывы" }
];

let profile = null;
let activeTab = "favorites";
let editOpen = false;
let allInterests = [];

function getDurationLabel(minutes) {
    if (minutes < 60) return `${minutes} мин`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest === 0 ? `${hours} ч` : `${hours} ч ${rest} мин`;
}

function formatDate(value) {
    // В базе время хранится в UTC в формате «2026-11-14 18:00:00»
    const date = new Date(`${value.replace(" ", "T")}Z`);

    if (Number.isNaN(date.getTime())) return "";

    return date.toLocaleDateString("ru-RU", {
        day: "numeric", month: "long", year: "numeric"
    });
}

function createAvatar(user, extraClass = "") {
    if (user.avatar) {
        const image = el("img", `avatar ${extraClass}`);
        image.src = user.avatar;
        image.alt = `Аватар ${user.username}`;
        return image;
    }

    return el("div", `avatar avatar-initial ${extraClass}`,
        user.username.trim().charAt(0).toUpperCase());
}

function createThumb(route) {
    const thumb = el("div", "item-thumb");

    if (route.image) {
        const image = el("img");
        image.src = route.image;
        image.alt = "";
        image.loading = "lazy";
        image.addEventListener("error", () => image.remove());
        thumb.append(image);
    }

    return thumb;
}

function showMessage(text) {
    content.replaceChildren(el("p", "page-message", text));
}

function showLoginPrompt() {
    const box = el("div", "page-message");
    box.append("Чтобы открыть личный кабинет, ");

    const link = el("a", "inline-link", "войди в аккаунт");
    link.href = "index.html?auth=login&next=profile.html";
    box.append(link, ".");

    content.replaceChildren(box);
}

// ---------- шапка профиля ----------

function createSummary() {
    const user = profile.user;
    const card = el("section", "profile-card");

    card.append(createAvatar(user, "avatar-large"));

    const info = el("div", "profile-info");
    const name = el("h1", null, user.username);

    if (user.role === "moderator") {
        name.append(" ", el("span", "role-badge", "модератор"));
    }

    info.append(
        name,
        el("p", "profile-email", user.email),
        el("p", "profile-since", `На сайте с ${formatDate(user.createdAt)}`)
    );

    const stats = el("div", "profile-stats");
    for (const [value, label] of user.role === "moderator" ? [] : [
        [profile.favorites.length, "в избранном"],
        [profile.ratings.length, "оценок"],
        [profile.myRoutes.length, "своих маршрутов"]
    ]) {
        const item = el("div");
        item.append(el("strong", null, String(value)), el("span", null, label));
        stats.append(item);
    }
    info.append(stats);

    const editButton = el("button", "auth-button profile-edit-button",
        editOpen ? "Закрыть редактирование" : "Редактировать профиль");
    editButton.type = "button";
    editButton.addEventListener("click", () => {
        editOpen = !editOpen;
        render();
    });

    card.append(info, editButton);
    return card;
}

// ---------- редактирование ----------

function resizeToAvatar(file) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const image = new Image();

        image.onload = () => {
            const size = 256;
            const canvas = document.createElement("canvas");
            canvas.width = size;
            canvas.height = size;

            // Квадратная обрезка по центру
            const side = Math.min(image.width, image.height);
            const sx = (image.width - side) / 2;
            const sy = (image.height - side) / 2;

            canvas.getContext("2d").drawImage(image, sx, sy, side, side, 0, 0, size, size);
            URL.revokeObjectURL(url);
            resolve(canvas.toDataURL("image/jpeg", 0.85));
        };

        image.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error("Не удалось прочитать картинку"));
        };

        image.src = url;
    });
}

// Интересы нужны рекомендациям: по ним подбираются маршруты новым пользователям
function createInterestsForm() {
    const form = el("form", "edit-form");
    form.append(el("h2", null, "Мои интересы"));
    form.append(el("p", "form-hint", "Отметь, что тебе нравится — мы подберём подходящие маршруты."));

    const list = el("div", "tag-list");
    const selected = new Set(profile.interests || []);

    for (const interest of allInterests) {
        const chip = el("label", "tag-chip");
        const input = el("input");
        input.type = "checkbox";
        input.value = interest;
        input.checked = selected.has(interest);
        chip.append(input, interest);
        list.append(chip);
    }

    const save = el("button", "primary-button", "Сохранить интересы");
    save.type = "submit";
    const message = el("p", "form-message");
    message.setAttribute("role", "status");

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        save.disabled = true;
        message.textContent = "Сохраняем...";
        message.className = "form-message";

        try {
            const chosen = [...list.querySelectorAll("input:checked")].map((input) => input.value);
            const result = await apiRequest("/profile/interests", { method: "PUT", body: { interests: chosen } });

            if (!result.ok) throw new Error(result.data.error || "Не удалось сохранить интересы");

            profile.interests = result.data.interests;
            message.textContent = "Интересы сохранены.";
            message.className = "form-message success";
        } catch (error) {
            message.textContent = networkErrorMessage(error);
            message.className = "form-message error";
        } finally {
            save.disabled = false;
        }
    });

    form.append(list, save, message);
    return form;
}

function createEditSection() {
    const section = el("section", "profile-edit");

    // --- имя и аватар ---
    const form = el("form", "edit-form");
    form.append(el("h2", null, "Профиль"));

    const nameLabel = el("label", null, "Имя пользователя");
    nameLabel.htmlFor = "edit-username";
    const nameInput = el("input");
    nameInput.id = "edit-username";
    nameInput.type = "text";
    nameInput.minLength = 3;
    nameInput.maxLength = 30;
    nameInput.required = true;
    nameInput.value = profile.user.username;

    const avatarRow = el("div", "avatar-edit");
    // undefined — не менять, null — убрать, строка — новая картинка
    let newAvatar;
    const preview = el("div", "avatar-preview");

    function paintPreview() {
        const shown = newAvatar === undefined ? profile.user.avatar : newAvatar;
        preview.replaceChildren(createAvatar({ ...profile.user, avatar: shown }, "avatar-large"));
    }

    const fileInput = el("input");
    fileInput.type = "file";
    fileInput.accept = "image/jpeg,image/png,image/webp";
    fileInput.id = "edit-avatar";
    fileInput.className = "visually-hidden";

    const chooseLabel = el("label", "auth-button", "Выбрать фото");
    chooseLabel.htmlFor = "edit-avatar";

    const removeButton = el("button", "auth-button", "Убрать фото");
    removeButton.type = "button";

    const message = el("p", "form-message");
    message.setAttribute("role", "status");

    fileInput.addEventListener("change", async () => {
        const file = fileInput.files[0];
        if (!file) return;

        if (file.size > 8 * 1024 * 1024) {
            message.textContent = "Файл слишком большой (максимум 8 МБ).";
            message.className = "form-message error";
            return;
        }

        try {
            newAvatar = await resizeToAvatar(file);
            message.textContent = "";
            paintPreview();
        } catch (error) {
            message.textContent = error.message;
            message.className = "form-message error";
        }
    });

    removeButton.addEventListener("click", () => {
        newAvatar = null;
        fileInput.value = "";
        paintPreview();
    });

    avatarRow.append(preview, el("div", "avatar-buttons"));
    avatarRow.lastChild.append(chooseLabel, fileInput, removeButton);
    paintPreview();

    const save = el("button", "primary-button", "Сохранить");
    save.type = "submit";

    form.append(nameLabel, nameInput, avatarRow, save, message);

    form.addEventListener("submit", async (event) => {
        event.preventDefault();

        const body = {};
        const username = nameInput.value.trim();

        if (username !== profile.user.username) body.username = username;
        if (newAvatar !== undefined) body.avatar = newAvatar;

        if (Object.keys(body).length === 0) {
            message.textContent = "Ты ничего не изменил.";
            message.className = "form-message";
            return;
        }

        save.disabled = true;
        message.textContent = "Сохраняем...";
        message.className = "form-message";

        try {
            const result = await apiRequest("/profile", { method: "PATCH", body });

            if (!result.ok) {
                throw new Error(result.data.error || "Не удалось сохранить");
            }

            profile.user = result.data.user;
            updateStoredUser({
                id: profile.user.id,
                username: profile.user.username,
                email: profile.user.email,
                role: profile.user.role
            });
            renderPageHeader();
            editOpen = false;
            render();
        } catch (error) {
            message.textContent = networkErrorMessage(error);
            message.className = "form-message error";
            save.disabled = false;
        }
    });

    // --- смена пароля ---
    const passwordForm = el("form", "edit-form");
    passwordForm.append(el("h2", null, "Смена пароля"));

    const currentLabel = el("label", null, "Текущий пароль");
    currentLabel.htmlFor = "current-password";
    const currentInput = el("input");
    currentInput.id = "current-password";
    currentInput.type = "password";
    currentInput.autocomplete = "current-password";
    currentInput.required = true;

    const newLabel = el("label", null, "Новый пароль (минимум 8 символов)");
    newLabel.htmlFor = "new-password";
    const newInput = el("input");
    newInput.id = "new-password";
    newInput.type = "password";
    newInput.autocomplete = "new-password";
    newInput.minLength = 8;
    newInput.required = true;

    const passwordSave = el("button", "primary-button", "Сменить пароль");
    passwordSave.type = "submit";
    const passwordMessage = el("p", "form-message");
    passwordMessage.setAttribute("role", "status");

    passwordForm.append(currentLabel, currentInput, newLabel, newInput, passwordSave, passwordMessage);

    passwordForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        passwordSave.disabled = true;
        passwordMessage.textContent = "Сохраняем...";
        passwordMessage.className = "form-message";

        try {
            const result = await apiRequest("/profile/password", {
                method: "POST",
                body: { currentPassword: currentInput.value, newPassword: newInput.value }
            });

            if (!result.ok) {
                throw new Error(result.data.error || "Не удалось сменить пароль");
            }

            passwordForm.reset();
            passwordMessage.textContent = "Пароль изменён. На других устройствах потребуется войти заново.";
            passwordMessage.className = "form-message success";
        } catch (error) {
            passwordMessage.textContent = networkErrorMessage(error);
            passwordMessage.className = "form-message error";
        } finally {
            passwordSave.disabled = false;
        }
    });

    section.append(...(profile.user.role === "moderator"
        ? [form, passwordForm]
        : [form, createInterestsForm(), passwordForm]));
    return section;
}

// ---------- вкладки ----------

function createTabs() {
    const counts = {
        favorites: profile.favorites.length,
        routes: profile.myRoutes.length,
        ratings: profile.ratings.length,
        reviews: (profile.reviews || []).length
    };

    const nav = el("div", "profile-tabs");
    nav.setAttribute("role", "tablist");

    for (const tab of TABS) {
        const button = el("button", "profile-tab", `${tab.label} · ${counts[tab.id]}`);
        button.type = "button";
        button.setAttribute("role", "tab");
        button.setAttribute("aria-selected", String(tab.id === activeTab));
        button.classList.toggle("active", tab.id === activeTab);
        button.addEventListener("click", () => {
            activeTab = tab.id;
            render();
        });
        nav.append(button);
    }

    return nav;
}

function emptyState(text, linkText) {
    const box = el("div", "empty-state", text);

    if (linkText) {
        const link = el("a", "inline-link", linkText);
        link.href = "index.html#routes";
        box.append(" ", link);
    }

    return box;
}

function createFavoritesPanel() {
    if (profile.favorites.length === 0) {
        return emptyState("В избранном пока пусто. Нажми ♡ на карточке маршрута.", "Выбрать маршрут →");
    }

    const list = el("ul", "item-list");

    for (const route of profile.favorites) {
        const item = el("li", "profile-item");
        const link = el("a", "item-main");
        link.href = `route.html?id=${route.id}`;

        const text = el("div", "item-text");
        text.append(
            el("strong", null, route.title),
            el("span", null,
                `${route.city} · ${route.category} · ${getDurationLabel(route.duration)}` +
                (route.rating === null ? "" : ` · ★ ${route.rating.toFixed(1)}`))
        );
        link.append(createThumb(route), text);

        const remove = el("button", "item-action active", "♥ Убрать");
        remove.type = "button";
        remove.addEventListener("click", async () => {
            remove.disabled = true;

            try {
                const result = await apiRequest(`/routes/${route.id}/favorite`, { method: "DELETE" });

                if (result.ok) {
                    profile.favorites = profile.favorites.filter((r) => r.id !== route.id);
                    render();
                    return;
                }
            } catch {
                // оставляем элемент, пользователь может повторить
            }

            remove.disabled = false;
        });

        item.append(link, remove);
        list.append(item);
    }

    return list;
}

function createRoutesPanel() {
    if (profile.myRoutes.length === 0) {
        const box = emptyState("Ты пока не добавлял маршруты. Здесь появятся твои маршруты и их статус модерации.");
        const add = el("a", "primary-button empty-action", "Предложить маршрут");
        add.href = "new-route.html";
        box.append(el("br"), add);
        return box;
    }

    const list = el("ul", "item-list");

    const add = el("a", "primary-button add-route-link", "+ Предложить маршрут");
    add.href = "new-route.html";

    for (const route of profile.myRoutes) {
        const item = el("li", "profile-item");
        const main = route.status === "approved" ? el("a", "item-main") : el("div", "item-main");

        if (route.status === "approved") main.href = `route.html?id=${route.id}`;

        const text = el("div", "item-text");
        text.append(
            el("strong", null, route.title),
            el("span", null,
                `${route.city} · ${route.category || "Прогулка"} · ${route.pointsCount} точек · добавлен ${formatDate(route.createdAt)}`)
        );

        if (route.moderationComment) {
            text.append(el("span", "moderation-comment", `Комментарий модератора: ${route.moderationComment}`));
        }

        main.append(createThumb(route), text);

        item.append(main, el("span", `status-chip status-${route.status}`, STATUS_LABELS[route.status]));

        // Одобренный маршрут уже опубликован и не меняется; остальные можно поправить или удалить
        if (route.status !== "approved") {
            const actions = el("div", "item-actions");

            const edit = el("a", "item-action", "Изменить");
            edit.href = `new-route.html?edit=${route.id}`;

            const remove = el("button", "item-action", "Удалить");
            remove.type = "button";
            remove.addEventListener("click", async () => {
                if (!confirm(`Удалить маршрут «${route.title}»?`)) return;

                remove.disabled = true;

                try {
                    const result = await apiRequest(`/routes/${route.id}`, { method: "DELETE" });

                    if (result.ok) {
                        profile.myRoutes = profile.myRoutes.filter((r) => r.id !== route.id);
                        render();
                        return;
                    }
                } catch {
                    // оставляем маршрут в списке
                }

                remove.disabled = false;
            });

            actions.append(edit, remove);
            item.append(actions);
        }

        list.append(item);
    }

    const wrapper = el("div");
    wrapper.append(add, list);
    return wrapper;
}

function createRatingsPanel() {
    if (profile.ratings.length === 0) {
        return emptyState("Ты пока не оценивал маршруты.", "Выбрать маршрут →");
    }

    const list = el("ul", "item-list");

    for (const route of profile.ratings) {
        const item = el("li", "profile-item");
        const link = el("a", "item-main");
        link.href = `route.html?id=${route.id}`;

        const text = el("div", "item-text");
        text.append(
            el("strong", null, route.title),
            el("span", null, `${route.city} · оценено ${formatDate(route.ratedAt)}`)
        );
        link.append(createThumb(route), text);

        const stars = el("span", "item-stars", "★".repeat(route.rating) + "☆".repeat(5 - route.rating));
        stars.title = `Твоя оценка: ${route.rating} из 5`;

        item.append(link, stars);
        list.append(item);
    }

    return list;
}

const REVIEW_LABELS = { pending: "На модерации", approved: "Опубликован", rejected: "Отклонён" };

function createReviewsPanel() {
    const reviews = profile.reviews || [];

    if (reviews.length === 0) {
        return emptyState("Ты пока не писал отзывы. Оставить отзыв можно на странице любого маршрута.", "Выбрать маршрут →");
    }

    const list = el("ul", "item-list");

    for (const review of reviews) {
        const item = el("li", "profile-item");
        const link = el("a", "item-main");
        link.href = `route.html?id=${review.routeId}`;

        const text = el("div", "item-text");
        text.append(
            el("strong", null, review.title),
            el("span", "review-snippet", review.text.length > 160 ? `${review.text.slice(0, 160)}…` : review.text)
        );

        if (review.status === "rejected" && review.moderationComment) {
            text.append(el("span", "moderation-comment", `Причина отказа: ${review.moderationComment}`));
        }

        link.append(text);
        item.append(link, el("span", `status-chip status-${review.status}`, REVIEW_LABELS[review.status]));
        list.append(item);
    }

    return list;
}

function render() {
    const panels = {
        favorites: createFavoritesPanel,
        routes: createRoutesPanel,
        ratings: createRatingsPanel,
        reviews: createReviewsPanel
    };

    const blocks = [createSummary()];
    if (editOpen) blocks.push(createEditSection());
    // У модератора нет избранного, оценок и своих маршрутов — только данные профиля
    if (profile.user.role !== "moderator") blocks.push(createTabs(), panels[activeTab]());

    content.replaceChildren(...blocks);
}

async function loadProfile() {
    if (!getUser()) {
        showLoginPrompt();
        return;
    }

    try {
        const result = await apiRequest("/profile");

        if (!result.ok) {
            if (result.status === 401) {
                showLoginPrompt();
                return;
            }

            throw new Error(result.data.error || "Не удалось загрузить профиль");
        }

        profile = result.data;

        if (allInterests.length === 0) {
            const list = await apiRequest("/routes/interests");
            if (list.ok) allInterests = list.data.interests;
        }

        render();
    } catch (error) {
        showMessage(networkErrorMessage(error));
    }
}

// Вход или выход (в том числе в другой вкладке) — перерисовать страницу
document.addEventListener("auth-changed", () => {
    renderPageHeader();
    loadProfile();
});

window.addEventListener("storage", (event) => {
    if (event.key === AUTH_KEY) location.reload();
});

renderPageHeader();
loadProfile();
