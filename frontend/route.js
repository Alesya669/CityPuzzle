const content = document.getElementById("route-content");

function getDurationLabel(minutes) {
    if (minutes < 60) return `${minutes} мин`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest === 0 ? `${hours} ч` : `${hours} ч ${rest} мин`;
}

function showMessage(text) {
    content.replaceChildren(el("p", "page-message", text));
}

function createPointCard(point) {
    const li = el("li", "point-card");
    li.append(el("div", "point-number", String(point.order)));

    const body = el("div", "point-body");
    body.append(el("h3", null, point.title));

    if (point.photo) {
        const photo = el("img", "point-photo");
        photo.src = point.photo;
        photo.alt = point.title;
        photo.loading = "lazy";
        photo.addEventListener("error", () => photo.remove());
        body.append(photo);
    }

    if (point.description) body.append(el("p", null, point.description));
    if (point.address) body.append(el("p", null, `Адрес: ${point.address}`));

    const hasCoords = point.latitude !== null && point.longitude !== null;

    if (hasCoords) {
        body.append(el("p", null,
            `Координаты: ${point.latitude.toFixed(6)}, ${point.longitude.toFixed(6)}`));
    }

    if (point.rating !== null) {
        const count = point.ratingsCount ? ` (${point.ratingsCount} оценок)` : "";
        body.append(el("p", null, `Рейтинг в 2ГИС: ★ ${point.rating.toFixed(1)}${count}`));
    }

    if (point.hours) body.append(el("p", null, `Режим работы: ${point.hours}`));

    const links = el("div", "point-links");
    // Поиск по координатам открывается в 2ГИС, даже если прямой ссылки на карточку нет
    // Без координат ищем в 2ГИС по названию и адресу
    const searchQuery = encodeURIComponent(
        [point.title, point.address].filter(Boolean).join(" "));
    const cardUrl = point.gisUrl || (hasCoords
        ? `https://2gis.ru/krasnodar?m=${point.longitude}%2C${point.latitude}%2F18`
        : `https://2gis.ru/krasnodar/search/${searchQuery}`);
    const gis = el("a", null, point.gisUrl ? "Открыть в 2ГИС ↗" : "Найти на карте 2ГИС ↗");
    gis.href = cardUrl;
    gis.target = "_blank";
    gis.rel = "noopener noreferrer";
    links.append(gis);
    body.append(links);

    li.append(body);
    return li;
}

// Блок «Оценки пользователей»: средняя оценка и сколько раз поставили каждую
function paintBreakdown(box, route) {
    box.replaceChildren(el("h2", "points-title", "Оценки пользователей"));

    if (route.userRatingsCount === 0) {
        box.append(el("p", "actions-note",
            "Пока никто не оценил маршрут — стань первым!" +
            (route.rating !== null ? ` Рейтинг мест в 2ГИС: ★ ${route.rating.toFixed(1)}.` : "")));
        return;
    }

    box.append(el("p", "breakdown-summary",
        `Средняя оценка: ${route.rating.toFixed(1)} из 5 · ${pluralRatings(route.userRatingsCount)}`));

    for (let value = 5; value >= 1; value--) {
        const count = route.ratingBreakdown[value] || 0;
        const share = Math.round((count / route.userRatingsCount) * 100);

        const row = el("div", "breakdown-row");
        const bar = el("div", "breakdown-bar");
        const fill = el("div", "breakdown-fill");
        fill.style.width = `${share}%`;
        bar.append(fill);

        row.append(el("span", "breakdown-label", `${value} ★`), bar, el("span", "breakdown-count", String(count)));
        box.append(row);
    }
}

function createActions(route, ratingBadge, breakdownBox) {
    const box = el("section", "route-actions");

    if (!getUser()) {
        const next = encodeURIComponent(`route.html?id=${route.id}`);
        const note = el("p", "actions-note", "Хочешь оценить маршрут или сохранить его в избранное? ");
        const login = el("a", null, "Войди в аккаунт");
        login.href = `index.html?auth=login&next=${next}`;
        note.append(login, ".");
        box.append(note);
        return box;
    }

    if (getUser().role === "moderator") {
        box.append(el("p", "actions-note", "Ты модератор: маршруты можно просматривать, но не оценивать и не сохранять в избранное."));
        return box;
    }

    // --- оценка ---
    const rateBox = el("div", "rate-box");
    rateBox.append(el("span", "rate-label", "Твоя оценка:"));

    const stars = el("div", "rate-stars");
    const status = el("span", "rate-status");
    let myRating = route.myRating;

    function paintStars() {
        stars.querySelectorAll("button").forEach((button, index) => {
            const active = myRating !== null && index < myRating;
            button.classList.toggle("active", active);
            button.textContent = active ? "★" : "☆";
        });
        status.textContent = myRating === null ? "" : "Спасибо за оценку!";
        clear.hidden = myRating === null;
    }

    for (let value = 1; value <= 5; value++) {
        const button = el("button", "rate-star");
        button.type = "button";
        button.setAttribute("aria-label", `Оценка ${value} из 5`);

        button.addEventListener("click", async () => {
            stars.querySelectorAll("button").forEach((b) => (b.disabled = true));
            status.textContent = "Сохраняем...";

            try {
                const result = await apiRequest(`/routes/${route.id}/rating`, {
                    method: "POST",
                    body: { rating: value }
                });

                if (!result.ok) {
                    throw new Error(result.data.error || "Не удалось сохранить оценку");
                }

                myRating = result.data.myRating;
                ratingBadge.textContent = ratingText(result.data.route);
                paintBreakdown(breakdownBox, result.data.route);
                paintStars();
            } catch (error) {
                status.textContent = networkErrorMessage(error);
            } finally {
                stars.querySelectorAll("button").forEach((b) => (b.disabled = false));
            }
        });

        stars.append(button);
    }

    const clear = el("button", "link-button", "Убрать оценку");
    clear.type = "button";

    clear.addEventListener("click", async () => {
        clear.disabled = true;

        try {
            const result = await apiRequest(`/routes/${route.id}/rating`, { method: "DELETE" });

            if (!result.ok) throw new Error(result.data.error || "Не удалось убрать оценку");

            myRating = null;
            ratingBadge.textContent = ratingText(result.data.route);
            paintBreakdown(breakdownBox, result.data.route);
            paintStars();
        } catch (error) {
            status.textContent = networkErrorMessage(error);
        } finally {
            clear.disabled = false;
        }
    });

    rateBox.append(stars, status, clear);
    paintStars();

    // --- избранное ---
    const favorite = el("button", "fav-large");
    favorite.type = "button";
    let isFavorite = route.isFavorite;

    function paintFavorite() {
        favorite.textContent = isFavorite ? "♥ В избранном" : "♡ В избранное";
        favorite.classList.toggle("active", isFavorite);
        favorite.setAttribute("aria-pressed", String(isFavorite));
    }

    favorite.addEventListener("click", async () => {
        favorite.disabled = true;

        try {
            const result = await apiRequest(`/routes/${route.id}/favorite`, {
                method: isFavorite ? "DELETE" : "PUT"
            });

            if (result.ok) {
                isFavorite = result.data.isFavorite;
                paintFavorite();
            } else {
                status.textContent = result.data.error || "Не удалось обновить избранное";
            }
        } catch (error) {
            status.textContent = networkErrorMessage(error);
        } finally {
            favorite.disabled = false;
        }
    });

    paintFavorite();
    box.append(rateBox, favorite);
    return box;
}

function reviewDate(value) {
    const date = new Date(`${value.replace(" ", "T")}Z`);
    return Number.isNaN(date.getTime())
        ? ""
        : date.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" });
}

const REVIEW_STATUS = {
    pending: "Отзыв на проверке у модератора — он появится на странице после одобрения.",
    approved: "Твой отзыв опубликован.",
    rejected: "Отзыв отклонён модератором."
};

function createReviewCard(review) {
    const card = el("article", "review-card");
    const head = el("div", "review-head");
    head.append(
        el("div", "avatar avatar-initial review-avatar", review.author.trim().charAt(0).toUpperCase()),
        el("strong", null, review.author)
    );

    if (review.rating) {
        head.append(el("span", "item-stars", "★".repeat(review.rating) + "☆".repeat(5 - review.rating)));
    }

    head.append(el("span", "review-date", reviewDate(review.createdAt)));
    card.append(head, el("p", "review-text", review.text));
    return card;
}

// Блок отзывов: список опубликованных и форма (для обычного пользователя)
function createReviewsSection(routeId) {
    const section = el("section", "reviews-section");
    section.append(el("h2", "points-title", "Отзывы"));
    const body = el("div", "reviews-body", "Загружаем отзывы...");
    section.append(body);

    async function load() {
        try {
            const result = await apiRequest(`/reviews/route/${routeId}`);
            if (!result.ok) throw new Error(result.data.error || "Не удалось загрузить отзывы");
            paint(result.data);
        } catch (error) {
            body.replaceChildren(el("p", "actions-note", networkErrorMessage(error)));
        }
    }

    function paint(data) {
        const nodes = [];
        const user = getUser();

        if (!user) {
            const note = el("p", "actions-note", "Хочешь оставить отзыв? ");
            const link = el("a", null, "Войди в аккаунт");
            link.href = `index.html?auth=login&next=${encodeURIComponent(`route.html?id=${routeId}`)}`;
            note.append(link, ".");
            nodes.push(note);
        } else if (data.canReview) {
            nodes.push(createReviewForm(data));
        }

        nodes.push(data.reviews.length === 0
            ? el("p", "actions-note", "Пока нет опубликованных отзывов.")
            : el("div", "review-list"));

        body.replaceChildren(...nodes);
        const list = body.querySelector(".review-list");
        if (list) list.append(...data.reviews.map(createReviewCard));
    }

    function createReviewForm(data) {
        const mine = data.mine;
        const form = el("form", "review-form");
        form.append(el("label", null, mine ? "Твой отзыв" : "Оставить отзыв"));

        const text = el("textarea");
        text.rows = 4;
        text.maxLength = data.limits.max;
        text.value = mine ? mine.text : "";
        text.placeholder = `Расскажи, как прошла прогулка (от ${data.limits.min} символов)`;
        form.querySelector("label").htmlFor = "review-text";
        text.id = "review-text";

        const counter = el("span", "review-counter");
        const updateCounter = () => { counter.textContent = `${text.value.length} / ${data.limits.max}`; };
        text.addEventListener("input", updateCounter);
        updateCounter();

        const message = el("p", "form-message");
        message.setAttribute("role", "status");

        if (mine) {
            message.textContent = REVIEW_STATUS[mine.status];
            message.className = `form-message review-status-${mine.status}`;
            if (mine.status === "rejected" && mine.moderationComment) {
                message.textContent += ` Причина: ${mine.moderationComment}`;
            }
        }

        const send = el("button", "primary-button", mine ? "Сохранить и отправить на проверку" : "Отправить на проверку");
        send.type = "submit";

        const buttons = el("div", "decision-buttons");
        buttons.append(send);

        if (mine) {
            const remove = el("button", "danger-button", "Удалить отзыв");
            remove.type = "button";
            remove.addEventListener("click", async () => {
                remove.disabled = true;
                await apiRequest(`/reviews/route/${routeId}`, { method: "DELETE" });
                load();
            });
            buttons.append(remove);
        }

        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            send.disabled = true;
            message.textContent = "Отправляем...";
            message.className = "form-message";

            try {
                const result = await apiRequest(`/reviews/route/${routeId}`, {
                    method: "POST",
                    body: { text: text.value }
                });

                if (!result.ok) throw new Error(result.data.error || "Не удалось отправить отзыв");

                load();
            } catch (error) {
                message.textContent = networkErrorMessage(error);
                message.className = "form-message error";
                send.disabled = false;
            }
        });

        form.append(text, counter, buttons, message);
        return form;
    }

    load();
    return section;
}

function renderRoute(route) {
    document.title = `${route.title} — CityPuzzle`;

    const head = el("section", "route-head");
    head.append(
        el("p", "route-location", `⌖ ${route.city} · ${route.category}`),
        el("h1", null, route.title),
        el("p", "route-description", route.description)
    );

    const ratingBadge = el("span", "route-rating", ratingText(route));
    const meta = el("div", "route-meta");
    meta.append(
        el("span", null, `◷ ${getDurationLabel(route.duration)}`),
        ...(route.distance === null ? [] : [el("span", null, `↗ ${route.distance} км`)]),
        el("span", null, `${route.points.length} точек`),
        ratingBadge
    );
    head.append(meta);

    const list = el("ol", "point-list");
    list.append(...route.points.map(createPointCard));

    const breakdownBox = el("section", "rating-breakdown");
    paintBreakdown(breakdownBox, route);

    const blocks = [
        head,
        createActions(route, ratingBadge, breakdownBox),
        breakdownBox,
        el("h2", "points-title", "Точки маршрута"),
        list,
        createReviewsSection(route.id)
    ];

    if (route.image) {
        const cover = el("img", "route-cover");
        cover.src = route.image;
        cover.alt = route.title;
        cover.addEventListener("error", () => cover.remove());
        blocks.unshift(cover);
    }

    content.replaceChildren(...blocks);
}

async function loadRoute() {
    const id = new URLSearchParams(location.search).get("id");

    if (!id) {
        showMessage("Маршрут не указан.");
        return;
    }

    try {
        const result = await apiRequest(`/routes/${encodeURIComponent(id)}`);

        if (!result.ok) throw new Error(result.data.error || "Не удалось загрузить маршрут");

        renderRoute(result.data.route);
    } catch (error) {
        showMessage(networkErrorMessage(error));
    }
}

// При входе или выходе на другой вкладке/в этой — перерисовать страницу
document.addEventListener("auth-changed", () => {
    renderPageHeader();
    loadRoute();
});

renderPageHeader();
loadRoute();
