const content = document.getElementById("moderation-content");

const DECISION_LABELS = { approved: "Одобрен", rejected: "Отклонён" };
const STATUS_LABELS = { pending: "На модерации", approved: "Одобрен", rejected: "Отклонён" };

let tab = "queue";      // "queue" | "history"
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

function createTabs(queueCount) {
    const nav = el("div", "profile-tabs");

    for (const [id, label] of [
        ["queue", `На проверке · ${queueCount}`],
        ["history", "История проверок"]
    ]) {
        const button = el("button", "profile-tab", label);
        button.type = "button";
        button.classList.toggle("active", tab === id);
        button.setAttribute("aria-selected", String(tab === id));
        button.addEventListener("click", () => {
            tab = id;
            openedId = null;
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

    const meta = el("p", "detail-meta",
        `Автор: ${route.author} · ${route.city} · категория: ${route.category || "—"} · ` +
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
        if (openedId !== null) {
            const result = await apiRequest(`/moderation/routes/${openedId}`);

            if (!result.ok) throw new Error(result.data.error || "Не удалось загрузить маршрут");

            content.replaceChildren(createDetail(result.data.route));
            return;
        }

        const [queue, history] = await Promise.all([
            apiRequest("/moderation/queue"),
            apiRequest("/moderation/history")
        ]);

        if (!queue.ok || !history.ok) {
            const failed = queue.ok ? history : queue;

            if (failed.status === 403) {
                showMessage("Этот раздел доступен только модераторам.");
                return;
            }

            throw new Error(failed.data.error || "Не удалось загрузить данные");
        }

        content.replaceChildren(
            el("h1", "moderation-title", "Панель модератора"),
            createTabs(queue.data.routes.length),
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
