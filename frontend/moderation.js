const content = document.getElementById("moderation-content");

const DECISION_LABELS = { approved: "Одобрен", rejected: "Отклонён" };
const STATUS_LABELS = { pending: "На модерации", approved: "Одобрен", rejected: "Отклонён" };

let tab = "queue";      // "queue" | "history" | "users"
let userQuery = "";
let onlyBanned = false;
let banFormUserId = null;
let openedUserId = null;   // открытый профиль пользователя или null
let openedId = null;    // открытый маршрут или null

function formatDateTime(value) {
    // В базе время хранится в UTC в формате «2026-11-14 18:00:00»
    const date = new Date(`${value.replace(" ", "T")}Z`);

    if (Number.isNaN(date.getTime())) return "";

    return date.toLocaleString("ru-RU", {
        day: "numeric", month: "long", year: "numeric",
        hour: "2-digit", minute: "2-digit"
    });
}

function showMessage(text) {
    content.replaceChildren(el("p", "page-message", text));
}

function showLoginPrompt() {
    const box = el("div", "page-message");
    box.append("Раздел для модераторов. ");

    const link = el("a", "inline-link", "Войди в аккаунт");
    link.href = "index.html?auth=login&next=moderation.html";
    box.append(link, ".");

    content.replaceChildren(box);
}

function createTabs(counts) {
    const nav = el("div", "profile-tabs");

    for (const [id, label] of [
        ["queue", `Маршруты · ${counts.queue}`],
        ["reviews", `Отзывы · ${counts.reviews}`],
        ["history", "История проверок"],
        ["users", "Пользователи"]
    ]) {
        const button = el("button", "profile-tab", label);
        button.type = "button";
        button.classList.toggle("active", tab === id);
        button.setAttribute("aria-selected", String(tab === id));
        button.addEventListener("click", () => {
            tab = id;
            openedId = null;
            openedUserId = null;
            load();
        });
        nav.append(button);
    }

    return nav;
}

function createQueue(routes) {
    if (routes.length === 0) {
        return el("div", "empty-state", "Очередь пуста: все маршруты проверены.");
    }

    const list = el("ul", "item-list");

    for (const route of routes) {
        const item = el("li", "profile-item");
        const main = el("button", "item-main item-button");
        main.type = "button";

        const text = el("div", "item-text");
        text.append(
            el("strong", null, route.title),
            el("span", null,
                `Автор: ${route.author} · ${route.category || "—"} · ${route.pointsCount} точек · отправлен ${formatDateTime(route.createdAt)}`)
        );
        main.append(text);
        main.addEventListener("click", () => {
            openedId = route.id;
            load();
        });

        item.append(main, el("span", "status-chip status-pending", "На модерации"));
        list.append(item);
    }

    return list;
}

function createHistory(history) {
    if (history.length === 0) {
        return el("div", "empty-state", "Решений пока нет.");
    }

    const list = el("ul", "item-list");

    for (const entry of history) {
        const item = el("li", "profile-item");
        const main = el("button", "item-main item-button");
        main.type = "button";

        const text = el("div", "item-text");
        text.append(
            el("strong", null, entry.title),
            el("span", null,
                `Проверил: ${entry.moderator} · автор: ${entry.author} · ${formatDateTime(entry.createdAt)}`)
        );

        if (entry.comment) {
            text.append(el("span", "moderation-comment", `Комментарий: ${entry.comment}`));
        }

        main.append(text);
        main.addEventListener("click", () => {
            openedId = entry.routeId;
            load();
        });

        item.append(main, el("span", `status-chip status-${entry.decision}`, DECISION_LABELS[entry.decision]));
        list.append(item);
    }

    return list;
}

function createReviewDecision(review) {
    const box = el("div", "decision-box");
    const comment = el("textarea");
    comment.rows = 2;
    comment.maxLength = 500;
    comment.placeholder = "Комментарий автору (необязательно, обычно — причина отказа)";
    comment.setAttribute("aria-label", "Комментарий автору отзыва");

    const approve = el("button", "primary-button", "Опубликовать");
    approve.type = "button";
    const reject = el("button", "danger-button", "Отклонить");
    reject.type = "button";
    const message = el("p", "form-message");

    async function send(action) {
        approve.disabled = true;
        reject.disabled = true;

        const result = await apiRequest(`/moderation/reviews/${review.id}/${action}`, {
            method: "POST",
            body: { comment: comment.value }
        });

        if (!result.ok) {
            message.textContent = result.data.error || "Не удалось сохранить решение";
            message.className = "form-message error";
            approve.disabled = false;
            reject.disabled = false;
            return;
        }

        load();
    }

    approve.addEventListener("click", () => send("approve"));
    reject.addEventListener("click", () => send("reject"));

    const buttons = el("div", "decision-buttons");
    buttons.append(approve, reject);
    box.append(comment, buttons, message);
    return box;
}

function createReviewsPanel(data) {
    const box = el("div", "reviews-panel");

    if (data.pending.length === 0) {
        box.append(el("div", "empty-state", "Новых отзывов нет."));
    } else {
        for (const review of data.pending) {
            const card = el("article", "review-card");
            const head = el("div", "review-head");

            const author = el("button", "link-button", review.author);
            author.type = "button";
            author.addEventListener("click", () => {
                tab = "users";
                openedUserId = review.authorId;
                load();
            });

            const route = el("a", "inline-link", review.routeTitle);
            route.href = `route.html?id=${review.routeId}`;
            route.target = "_blank";
            route.rel = "noopener";

            head.append(author, " о маршруте ", route, el("span", "review-date", formatDateTime(review.createdAt)));
            card.append(head, el("p", "review-text", review.text), createReviewDecision(review));
            box.append(card);
        }
    }

    box.append(el("h2", "points-title", "Последние решения"));

    if (data.decided.length === 0) {
        box.append(el("div", "empty-state", "Решений пока нет."));
    } else {
        const list = el("ul", "item-list");

        for (const review of data.decided) {
            const item = el("li", "profile-item");
            const text = el("div", "item-text");
            text.append(
                el("strong", null, `${review.author} · ${review.routeTitle}`),
                el("span", "review-snippet", review.text.length > 160 ? `${review.text.slice(0, 160)}…` : review.text),
                el("span", null, `${review.moderator || "—"} · ${review.moderatedAt ? formatDateTime(review.moderatedAt) : ""}`)
            );

            if (review.comment) text.append(el("span", "moderation-comment", `Комментарий: ${review.comment}`));

            item.append(text, el("span", `status-chip status-${review.status}`, DECISION_LABELS[review.status === "approved" ? "approved" : "rejected"]));
            list.append(item);
        }

        box.append(list);
    }

    return box;
}

function createUserAvatar(user) {
    if (user.avatar) {
        const image = el("img", "avatar");
        image.src = user.avatar;
        image.alt = `Аватар ${user.username}`;
        return image;
    }

    return el("div", "avatar avatar-initial", user.username.trim().charAt(0).toUpperCase());
}

function createBanForm(user) {
    const form = el("form", "ban-form");
    const label = el("label", null, `Причина блокировки «${user.username}» (увидит пользователь при входе)`);
    label.htmlFor = "ban-reason";

    const reason = el("input");
    reason.id = "ban-reason";
    reason.type = "text";
    reason.maxLength = 300;
    reason.required = true;
    reason.placeholder = "Например: оскорбительное имя пользователя";

    const message = el("p", "form-message");
    message.setAttribute("role", "status");

    const confirm = el("button", "danger-button", "Заблокировать");
    confirm.type = "submit";
    const cancel = el("button", "auth-button", "Отмена");
    cancel.type = "button";
    cancel.addEventListener("click", () => {
        banFormUserId = null;
        load();
    });

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        confirm.disabled = true;

        const result = await apiRequest(`/moderation/users/${user.id}/ban`, {
            method: "POST",
            body: { reason: reason.value }
        });

        if (!result.ok) {
            message.textContent = result.data.error || "Не удалось заблокировать";
            message.className = "form-message error";
            confirm.disabled = false;
            return;
        }

        banFormUserId = null;
        load();
    });

    const buttons = el("div", "decision-buttons");
    buttons.append(confirm, cancel);
    form.append(label, reason, buttons, message);
    return form;
}

function createUsersPanel(users, log) {
    const box = el("div", "users-panel");

    const search = el("form", "user-search");
    const input = el("input");
    input.type = "search";
    input.placeholder = "Поиск по имени пользователя";
    input.value = userQuery;
    input.setAttribute("aria-label", "Поиск по имени пользователя");

    const bannedLabel = el("label", "checkbox-label");
    const bannedCheckbox = el("input");
    bannedCheckbox.type = "checkbox";
    bannedCheckbox.checked = onlyBanned;
    bannedLabel.append(bannedCheckbox, " только заблокированные");

    const go = el("button", "auth-button", "Найти");
    go.type = "submit";
    search.append(input, bannedLabel, go);
    search.addEventListener("submit", (event) => {
        event.preventDefault();
        userQuery = input.value.trim();
        onlyBanned = bannedCheckbox.checked;
        load();
    });
    box.append(search);

    if (users.length === 0) {
        box.append(el("div", "empty-state", "Пользователи не найдены."));
    } else {
        const list = el("ul", "item-list");

        for (const user of users) {
            const item = el("li", "profile-item user-item");
            const text = el("div", "item-text");
            const nameButton = el("button", "link-button user-name-button", user.username);
            nameButton.type = "button";
            nameButton.title = "Открыть профиль";
            nameButton.addEventListener("click", () => {
                openedUserId = user.id;
                banFormUserId = null;
                load();
            });

            text.append(
                nameButton,
                el("span", null,
                    `Регистрация: ${formatDateTime(user.createdAt)} · маршрутов: ${user.routesCount} · оценок: ${user.ratingsCount}`)
            );

            if (user.bannedAt) {
                text.append(el("span", "moderation-comment",
                    `Заблокирован ${formatDateTime(user.bannedAt)}. Причина: ${user.banReason || "—"}`));
            }

            const action = el("button", user.bannedAt ? "auth-button" : "danger-button",
                user.bannedAt ? "Разблокировать" : "Заблокировать");
            action.type = "button";
            action.addEventListener("click", async () => {
                if (user.bannedAt) {
                    action.disabled = true;
                    await apiRequest(`/moderation/users/${user.id}/unban`, { method: "POST" });
                } else {
                    banFormUserId = banFormUserId === user.id ? null : user.id;
                }
                load();
            });

            item.append(createUserAvatar(user), text, action);
            list.append(item);

            if (banFormUserId === user.id && !user.bannedAt) {
                const wrapper = el("li", "ban-form-row");
                wrapper.append(createBanForm(user));
                list.append(wrapper);
            }
        }

        box.append(list);
    }

    box.append(el("h2", "points-title", "История блокировок"));

    if (log.length === 0) {
        box.append(el("div", "empty-state", "Блокировок пока не было."));
    } else {
        const list = el("ul", "item-list");

        for (const entry of log) {
            const item = el("li", "profile-item");
            const text = el("div", "item-text");
            text.append(
                el("strong", null, `${entry.action === "ban" ? "Заблокирован" : "Разблокирован"}: ${entry.user}`),
                el("span", null, `${entry.moderator} · ${formatDateTime(entry.createdAt)}`)
            );
            if (entry.reason) text.append(el("span", "moderation-comment", `Причина: ${entry.reason}`));
            item.append(text);
            list.append(item);
        }

        box.append(list);
    }

    return box;
}

function createUserDetail(data) {
    const { user, routes, bans } = data;
    const box = el("section", "moderation-detail");

    const back = el("button", "back-link back-button", "← К списку пользователей");
    back.type = "button";
    back.addEventListener("click", () => {
        openedUserId = null;
        banFormUserId = null;
        load();
    });

    const head = el("div", "detail-head");
    head.append(createUserAvatar(user), el("h1", null, user.username));
    if (user.bannedAt) head.append(el("span", "status-chip status-rejected", "Заблокирован"));

    box.append(back, head, el("p", "detail-meta",
        `На сайте с ${formatDateTime(user.createdAt)} · маршрутов: ${routes.length} · ` +
        `оценок: ${user.ratingsCount} · в избранном: ${user.favoritesCount}`));

    if (user.bannedAt) {
        box.append(el("p", "moderation-comment",
            `Заблокирован ${formatDateTime(user.bannedAt)}. Причина: ${user.banReason || "—"}`));
    }

    const action = el("button", user.bannedAt ? "auth-button" : "danger-button",
        user.bannedAt ? "Разблокировать" : "Заблокировать");
    action.type = "button";
    action.addEventListener("click", async () => {
        if (user.bannedAt) {
            action.disabled = true;
            await apiRequest(`/moderation/users/${user.id}/unban`, { method: "POST" });
            load();
        } else {
            banFormUserId = banFormUserId === user.id ? null : user.id;
            load();
        }
    });
    box.append(action);

    if (banFormUserId === user.id && !user.bannedAt) box.append(createBanForm(user));

    box.append(el("h2", "points-title", `Маршруты пользователя · ${routes.length}`));

    if (routes.length === 0) {
        box.append(el("div", "empty-state", "Маршрутов нет."));
    } else {
        const list = el("ul", "item-list");

        for (const route of routes) {
            const item = el("li", "profile-item");
            const main = el("button", "item-main item-button");
            main.type = "button";
            const text = el("div", "item-text");
            text.append(el("strong", null, route.title),
                el("span", null, `${route.category || "—"} · ${formatDateTime(route.createdAt)}`));
            main.append(text);
            main.addEventListener("click", () => {
                openedUserId = null;
                openedId = route.id;
                load();
            });
            item.append(main, el("span", `status-chip status-${route.status}`, STATUS_LABELS[route.status]));
            list.append(item);
        }

        box.append(list);
    }

    if (bans.length > 0) {
        box.append(el("h2", "points-title", "История блокировок"));
        const list = el("ul", "item-list");

        for (const entry of bans) {
            const item = el("li", "profile-item");
            const text = el("div", "item-text");
            text.append(
                el("strong", null, entry.action === "ban" ? "Заблокирован" : "Разблокирован"),
                el("span", null, `${entry.moderator} · ${formatDateTime(entry.createdAt)}`)
            );
            if (entry.reason) text.append(el("span", "moderation-comment", `Причина: ${entry.reason}`));
            item.append(text);
            list.append(item);
        }

        box.append(list);
    }

    return box;
}

function createDetail(route) {
    const box = el("section", "moderation-detail");

    const back = el("button", "back-link back-button", "← К списку");
    back.type = "button";
    back.addEventListener("click", () => {
        openedId = null;
        load();
    });

    const head = el("div", "detail-head");
    head.append(
        el("h1", null, route.title),
        el("span", `status-chip status-${route.status}`, STATUS_LABELS[route.status])
    );

    const authorButton = el("button", "link-button", route.author);
    authorButton.type = "button";
    authorButton.title = "Открыть профиль автора";
    authorButton.addEventListener("click", () => {
        openedId = null;
        openedUserId = route.authorId;
        tab = "users";
        load();
    });

    const meta = el("p", "detail-meta");
    meta.append("Автор: ", authorButton, ` · ${route.city} · категория: ${route.category || "—"} · ` +
        `~${route.duration} мин · отправлен ${formatDateTime(route.createdAt)}`);

    box.append(back, head, meta);

    if (route.tags.length > 0) {
        const tags = el("div", "tag-list readonly");
        for (const tag of route.tags) tags.append(el("span", "tag-chip", tag));
        box.append(tags);
    }

    if (route.image) {
        const cover = el("img", "route-cover");
        cover.src = route.image;
        cover.alt = "Фото маршрута";
        box.append(cover);
    }

    box.append(el("p", "detail-description", route.description));

    box.append(el("h2", "points-title", `Точки маршрута · ${route.points.length}`));

    const list = el("ol", "point-list");
    for (const point of route.points) {
        const li = el("li", "point-card");
        li.append(el("div", "point-number", String(point.order)));

        const body = el("div", "point-body");
        body.append(el("h3", null, point.title));

        if (point.address) body.append(el("p", null, point.address));

        if (point.gisUrl) {
            const link = el("a", "inline-link", "Открыть в 2ГИС ↗");
            link.href = point.gisUrl;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            const linkRow = el("p", "point-links");
            linkRow.append(link);
            body.append(linkRow);
        } else {
            body.append(el("p", null, "Ссылка не указана"));
        }

        li.append(body);
        list.append(li);
    }
    box.append(list);

    if (route.decisions.length > 0) {
        box.append(el("h2", "points-title", "Решения по этому маршруту"));
        const log = el("ul", "item-list");

        for (const decision of route.decisions) {
            const item = el("li", "profile-item");
            const text = el("div", "item-text");
            text.append(
                el("strong", null, `${DECISION_LABELS[decision.decision]} — ${decision.moderator}`),
                el("span", null, formatDateTime(decision.createdAt))
            );

            if (decision.comment) {
                text.append(el("span", "moderation-comment", decision.comment));
            }

            item.append(text);
            log.append(item);
        }

        box.append(log);
    }

    if (route.status === "pending") {
        box.append(createDecisionBox(route));
    }

    return box;
}

function createDecisionBox(route) {
    const box = el("div", "decision-box");
    box.append(el("h2", "points-title", "Решение"));

    const label = el("label", null, "Комментарий автору (необязательно, обычно — причина отказа)");
    label.htmlFor = "decision-comment";

    const comment = el("textarea");
    comment.id = "decision-comment";
    comment.rows = 3;
    comment.maxLength = 500;

    const message = el("p", "form-message");
    message.setAttribute("role", "status");

    const approve = el("button", "primary-button", "Одобрить и опубликовать");
    approve.type = "button";

    const reject = el("button", "danger-button", "Отклонить");
    reject.type = "button";

    async function send(action) {
        approve.disabled = true;
        reject.disabled = true;
        message.textContent = "Сохраняем...";
        message.className = "form-message";

        try {
            const result = await apiRequest(`/moderation/routes/${route.id}/${action}`, {
                method: "POST",
                body: { comment: comment.value }
            });

            if (!result.ok) {
                throw new Error(result.data.error || "Не удалось сохранить решение");
            }

            openedId = null;
            await load();
        } catch (error) {
            message.textContent = networkErrorMessage(error);
            message.className = "form-message error";
            approve.disabled = false;
            reject.disabled = false;
        }
    }

    approve.addEventListener("click", () => send("approve"));
    reject.addEventListener("click", () => send("reject"));

    const buttons = el("div", "decision-buttons");
    buttons.append(approve, reject);

    box.append(label, comment, buttons, message);
    return box;
}

async function load() {
    const user = getUser();

    if (!user) {
        showLoginPrompt();
        return;
    }

    if (user.role !== "moderator") {
        showMessage("Этот раздел доступен только модераторам.");
        return;
    }

    try {
        if (openedUserId !== null) {
            const result = await apiRequest(`/moderation/users/${openedUserId}`);

            if (!result.ok) throw new Error(result.data.error || "Не удалось загрузить профиль");

            content.replaceChildren(createUserDetail(result.data));
            return;
        }

        if (openedId !== null) {
            const result = await apiRequest(`/moderation/routes/${openedId}`);

            if (!result.ok) throw new Error(result.data.error || "Не удалось загрузить маршрут");

            content.replaceChildren(createDetail(result.data.route));
            return;
        }

        if (tab === "users") {
            const params = new URLSearchParams();
            if (userQuery) params.set("q", userQuery);
            if (onlyBanned) params.set("banned", "1");

            const [users, log, counts] = await Promise.all([
                apiRequest(`/moderation/users?${params}`),
                apiRequest("/moderation/ban-log"),
                apiRequest("/moderation/counts")
            ]);

            if (!users.ok || !log.ok || !counts.ok) {
                throw new Error((users.data && users.data.error) || "Не удалось загрузить пользователей");
            }

            content.replaceChildren(
                el("h1", "moderation-title", "Панель модератора"),
                createTabs(counts.data),
                createUsersPanel(users.data.users, log.data.log)
            );
            return;
        }

        if (tab === "reviews") {
            const [reviews, counts] = await Promise.all([
                apiRequest("/moderation/reviews"),
                apiRequest("/moderation/counts")
            ]);

            if (!reviews.ok || !counts.ok) {
                throw new Error((reviews.data && reviews.data.error) || "Не удалось загрузить отзывы");
            }

            content.replaceChildren(
                el("h1", "moderation-title", "Панель модератора"),
                createTabs(counts.data),
                createReviewsPanel(reviews.data)
            );
            return;
        }

        const [queue, history, counts] = await Promise.all([
            apiRequest("/moderation/queue"),
            apiRequest("/moderation/history"),
            apiRequest("/moderation/counts")
        ]);

        if (!queue.ok || !history.ok || !counts.ok) {
            const failed = !queue.ok ? queue : !history.ok ? history : counts;

            if (failed.status === 403) {
                showMessage("Этот раздел доступен только модераторам.");
                return;
            }

            throw new Error(failed.data.error || "Не удалось загрузить данные");
        }

        content.replaceChildren(
            el("h1", "moderation-title", "Панель модератора"),
            createTabs(counts.data),
            tab === "queue" ? createQueue(queue.data.routes) : createHistory(history.data.history)
        );
    } catch (error) {
        showMessage(networkErrorMessage(error));
    }
}

document.addEventListener("auth-changed", () => {
    renderPageHeader();
    load();
});

renderPageHeader();
load();
