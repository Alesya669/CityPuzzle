const express = require("express");
const db = require("../database/db");
const { schedule: scheduleMl } = require("../services/mlRunner");
const { optionalAuth, requireAuth, forbidModerator } = require("../middleware/auth");
const { ROUTE_SELECT, formatRoute, formatRoutes } = require("../services/routes");
const { saveRouteImage, deleteRouteImage } = require("../services/uploads");
const { INTERESTS } = require("../services/interests");
const { validateRouteInput } = require("../services/routeInput");

const MAX_PENDING_PER_USER = 5;
const DEFAULT_MINUTES_PER_POINT = 20;

const router = express.Router();

function favoriteIds(user) {
    if (!user) return new Set();

    return new Set(
        db.prepare("SELECT route_id FROM favorites WHERE user_id = ?")
            .all(user.id)
            .map((row) => row.route_id)
    );
}

// Сколько оценок каждого достоинства: { 1: n, 2: n, ... 5: n }
function ratingBreakdown(routeId) {
    const breakdown = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };

    db.prepare("SELECT rating, COUNT(*) AS n FROM ratings WHERE route_id = ? GROUP BY rating")
        .all(routeId)
        .forEach((row) => { breakdown[row.rating] = row.n; });

    return breakdown;
}

function parseId(req, res) {
    const id = Number.parseInt(req.params.id, 10);

    if (!Number.isInteger(id) || id < 1) {
        res.status(400).json({ error: "Некорректный номер маршрута" });
        return null;
    }

    return id;
}

function findApprovedRoute(id) {
    return db.prepare(`${ROUTE_SELECT} WHERE r.id = ? AND r.status = 'approved'`).get(id);
}

// GET /api/routes — каталог одобренных маршрутов
router.get("/", optionalAuth, (req, res) => {
    try {
        const rows = db.prepare(`
            ${ROUTE_SELECT}
            WHERE r.status = 'approved'
            ORDER BY r.id
        `).all();

        const favorites = favoriteIds(req.user);

        res.json({ routes: formatRoutes(rows, favorites) });
    } catch (error) {
        console.error("Ошибка получения маршрутов:", error);
        res.status(500).json({ error: "Не удалось загрузить маршруты" });
    }
});

// GET /api/routes/favorites — избранное текущего пользователя
// (объявлен до /:id, иначе «favorites» воспринялось бы как номер маршрута)
router.get("/favorites", requireAuth, (req, res) => {
    try {
        const rows = db.prepare(`
            ${ROUTE_SELECT}
            WHERE r.status = 'approved'
              AND r.id IN (SELECT route_id FROM favorites WHERE user_id = ?)
            ORDER BY r.id
        `).all(req.user.id);

        res.json({ routes: rows.map((row) => formatRoute(row, true)) });
    } catch (error) {
        console.error("Ошибка получения избранного:", error);
        res.status(500).json({ error: "Не удалось загрузить избранное" });
    }
});

// GET /api/routes/interests — список категорий и интересов для формы
router.get("/interests", (req, res) => {
    res.json({ interests: INTERESTS });
});

// Запись маршрута пользователя: маршрут, точки и интересы одной транзакцией
function writePointsAndTags(routeId, input) {
    const insertPoint = db.prepare(`
        INSERT INTO route_points (route_id, sort_order, title, gis_url)
        VALUES (?, ?, ?, ?)
    `);
    input.points.forEach((point, index) => {
        insertPoint.run(routeId, index + 1, point.title, point.gisUrl);
    });

    const insertTag = db.prepare("INSERT INTO route_tags (route_id, tag) VALUES (?, ?)");
    input.tags.forEach((tag) => insertTag.run(routeId, tag));
}

// POST /api/routes — предложить маршрут (уходит на модерацию)
router.post("/", requireAuth, forbidModerator, (req, res) => {
    const checked = validateRouteInput(req.body);

    if (checked.error) {
        return res.status(400).json({ error: checked.error });
    }

    const input = checked.value;

    // Фото необязательно; сохраняем файл до записи в базу и удаляем, если запись не удалась
    let imageUrl = null;
    if (req.body.image !== undefined && req.body.image !== null) {
        try {
            imageUrl = saveRouteImage(req.body.image);
        } catch (error) {
            return res.status(400).json({ error: error.message });
        }
    }

    try {
        const pending = db.prepare(
            "SELECT COUNT(*) AS n FROM routes WHERE user_id = ? AND status = 'pending'"
        ).get(req.user.id).n;

        if (pending >= MAX_PENDING_PER_USER) {
            deleteRouteImage(imageUrl);
            return res.status(429).json({
                error: `Уже ${MAX_PENDING_PER_USER} маршрутов ждут проверки. Дождись решения модератора.`
            });
        }

        const create = db.transaction(() => {
            const routeId = db.prepare(`
                INSERT INTO routes
                    (user_id, title, description, city, category, duration_minutes, image_url, status)
                VALUES (?, ?, ?, 'Краснодар', ?, ?, ?, 'pending')
            `).run(
                req.user.id, input.title, input.description, input.category,
                input.duration ?? input.points.length * DEFAULT_MINUTES_PER_POINT,
                imageUrl
            ).lastInsertRowid;

            writePointsAndTags(routeId, input);
            return Number(routeId);
        });

        res.status(201).json({
            message: "Маршрут отправлен на модерацию",
            route: { id: create(), status: "pending" }
        });
    } catch (error) {
        deleteRouteImage(imageUrl);
        console.error("Ошибка добавления маршрута:", error);
        res.status(500).json({ error: "Не удалось сохранить маршрут" });
    }
});

// PUT /api/routes/:id — изменить свой маршрут и отправить на проверку заново
router.put("/:id", requireAuth, forbidModerator, (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;

    const checked = validateRouteInput(req.body);

    if (checked.error) {
        return res.status(400).json({ error: checked.error });
    }

    const input = checked.value;
    const imageField = req.body.image; // undefined — не менять, null — убрать, строка — новое фото

    try {
        const route = db.prepare("SELECT user_id, status, image_url FROM routes WHERE id = ?").get(id);

        if (!route || route.user_id !== req.user.id) {
            return res.status(404).json({ error: "Маршрут не найден" });
        }

        if (route.status === "approved") {
            return res.status(403).json({ error: "Одобренный маршрут изменить нельзя" });
        }

        let newImageUrl = route.image_url;

        if (imageField === null) {
            newImageUrl = null;
        } else if (imageField !== undefined) {
            try {
                newImageUrl = saveRouteImage(imageField);
            } catch (error) {
                return res.status(400).json({ error: error.message });
            }
        }

        db.transaction(() => {
            db.prepare(`
                UPDATE routes
                   SET title = ?, description = ?, category = ?, duration_minutes = ?,
                       image_url = ?, status = 'pending', moderation_comment = NULL
                 WHERE id = ?
            `).run(
                input.title, input.description, input.category,
                input.duration ?? input.points.length * DEFAULT_MINUTES_PER_POINT,
                newImageUrl, id
            );

            db.prepare("DELETE FROM route_points WHERE route_id = ?").run(id);
            db.prepare("DELETE FROM route_tags WHERE route_id = ?").run(id);
            writePointsAndTags(id, input);
        })();

        if (newImageUrl !== route.image_url) deleteRouteImage(route.image_url);

        res.json({ message: "Маршрут отправлен на модерацию", route: { id, status: "pending" } });
    } catch (error) {
        console.error("Ошибка изменения маршрута:", error);
        res.status(500).json({ error: "Не удалось сохранить маршрут" });
    }
});

// DELETE /api/routes/:id — удалить свой маршрут (кроме одобренного)
router.delete("/:id", requireAuth, (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;

    try {
        const route = db.prepare("SELECT user_id, status, image_url FROM routes WHERE id = ?").get(id);

        if (!route || route.user_id !== req.user.id) {
            return res.status(404).json({ error: "Маршрут не найден" });
        }

        if (route.status === "approved") {
            return res.status(403).json({ error: "Опубликованный маршрут удалить нельзя" });
        }

        db.prepare("DELETE FROM routes WHERE id = ?").run(id);
        deleteRouteImage(route.image_url);
        res.json({ message: "Маршрут удалён" });
    } catch (error) {
        console.error("Ошибка удаления маршрута:", error);
        res.status(500).json({ error: "Не удалось удалить маршрут" });
    }
});

// GET /api/routes/:id — маршрут с упорядоченными точками
router.get("/:id", optionalAuth, (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;

    try {
        const row = findApprovedRoute(id);

        if (!row) {
            return res.status(404).json({ error: "Маршрут не найден" });
        }

        const points = db.prepare(`
            SELECT sort_order AS "order", title, description, address,
                   latitude, longitude, photo_url AS photo, gis_url AS gisUrl,
                   rating_2gis AS rating, ratings_count_2gis AS ratingsCount,
                   hours
            FROM route_points
            WHERE route_id = ?
            ORDER BY sort_order
        `).all(id);

        let myRating = null;
        let isFavorite = false;

        if (req.user) {
            // История просмотров нужна ML-рекомендациям (модераторы и авторы не считаются)
            if (req.user.role !== "moderator" && row.user_id !== req.user.id) {
                db.prepare(`
                    INSERT INTO route_views (user_id, route_id) VALUES (?, ?)
                    ON CONFLICT (user_id, route_id)
                    DO UPDATE SET views = views + 1, last_viewed_at = CURRENT_TIMESTAMP
                `).run(req.user.id, id);
            }

            const mine = db.prepare(
                "SELECT rating FROM ratings WHERE user_id = ? AND route_id = ?"
            ).get(req.user.id, id);
            myRating = mine ? mine.rating : null;

            isFavorite = Boolean(db.prepare(
                "SELECT 1 FROM favorites WHERE user_id = ? AND route_id = ?"
            ).get(req.user.id, id));
        }

        res.json({
            route: {
                ...formatRoute(row, isFavorite),
                points,
                myRating,
                ratingBreakdown: ratingBreakdown(id)
            }
        });
    } catch (error) {
        console.error("Ошибка получения маршрута:", error);
        res.status(500).json({ error: "Не удалось загрузить маршрут" });
    }
});

// POST /api/routes/:id/rating — поставить или изменить свою оценку (1–5)
router.post("/:id/rating", requireAuth, forbidModerator, (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;

    const rating = req.body && req.body.rating;

    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
        return res.status(400).json({ error: "Оценка должна быть целым числом от 1 до 5" });
    }

    try {
        const route = findApprovedRoute(id);

        if (!route) {
            return res.status(404).json({ error: "Маршрут не найден" });
        }

        if (route.user_id === req.user.id) {
            return res.status(403).json({ error: "Нельзя оценивать собственный маршрут" });
        }

        db.prepare(`
            INSERT INTO ratings (user_id, route_id, rating)
            VALUES (?, ?, ?)
            ON CONFLICT (user_id, route_id)
            DO UPDATE SET rating = excluded.rating, created_at = CURRENT_TIMESTAMP
        `).run(req.user.id, id, rating);

        const favorites = favoriteIds(req.user);
        scheduleMl();

        res.json({
            route: {
                ...formatRoute(findApprovedRoute(id), favorites.has(id)),
                ratingBreakdown: ratingBreakdown(id)
            },
            myRating: rating
        });
    } catch (error) {
        console.error("Ошибка сохранения оценки:", error);
        res.status(500).json({ error: "Не удалось сохранить оценку" });
    }
});

// DELETE /api/routes/:id/rating — убрать свою оценку
router.delete("/:id/rating", requireAuth, forbidModerator, (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;

    try {
        const route = findApprovedRoute(id);

        if (!route) {
            return res.status(404).json({ error: "Маршрут не найден" });
        }

        db.prepare("DELETE FROM ratings WHERE user_id = ? AND route_id = ?").run(req.user.id, id);

        const favorites = favoriteIds(req.user);
        scheduleMl();

        res.json({
            route: {
                ...formatRoute(findApprovedRoute(id), favorites.has(id)),
                ratingBreakdown: ratingBreakdown(id)
            },
            myRating: null
        });
    } catch (error) {
        console.error("Ошибка удаления оценки:", error);
        res.status(500).json({ error: "Не удалось убрать оценку" });
    }
});

// PUT /api/routes/:id/favorite — добавить в избранное
router.put("/:id/favorite", requireAuth, forbidModerator, (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;

    try {
        if (!findApprovedRoute(id)) {
            return res.status(404).json({ error: "Маршрут не найден" });
        }

        db.prepare("INSERT OR IGNORE INTO favorites (user_id, route_id) VALUES (?, ?)")
            .run(req.user.id, id);

        scheduleMl();
        res.json({ isFavorite: true });
    } catch (error) {
        console.error("Ошибка добавления в избранное:", error);
        res.status(500).json({ error: "Не удалось добавить в избранное" });
    }
});

// DELETE /api/routes/:id/favorite — убрать из избранного
router.delete("/:id/favorite", requireAuth, (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;

    try {
        db.prepare("DELETE FROM favorites WHERE user_id = ? AND route_id = ?")
            .run(req.user.id, id);

        scheduleMl();
        res.json({ isFavorite: false });
    } catch (error) {
        console.error("Ошибка удаления из избранного:", error);
        res.status(500).json({ error: "Не удалось убрать из избранного" });
    }
});

module.exports = router;
