const express = require("express");
const db = require("../database/db");
const { requireModerator } = require("../middleware/auth");
const { schedule: scheduleMl } = require("../services/mlRunner");

const router = express.Router();

// Все маршруты этого раздела доступны только модераторам
router.use(requireModerator);

function parseId(req, res) {
    const id = Number.parseInt(req.params.id, 10);

    if (!Number.isInteger(id) || id < 1) {
        res.status(400).json({ error: "Некорректный номер маршрута" });
        return null;
    }

    return id;
}

// GET /api/moderation/queue — маршруты на модерации, старые сверху
router.get("/queue", (req, res) => {
    try {
        const routes = db.prepare(`
            SELECT r.id, r.title, r.description, r.category,
                   r.created_at AS createdAt,
                   u.username AS author,
                   (SELECT COUNT(*) FROM route_points p WHERE p.route_id = r.id) AS pointsCount
              FROM routes r
              JOIN users u ON u.id = r.user_id
             WHERE r.status = 'pending'
             ORDER BY r.created_at ASC, r.id ASC
        `).all();

        res.json({ routes });
    } catch (error) {
        console.error("Ошибка очереди модерации:", error);
        res.status(500).json({ error: "Не удалось загрузить очередь" });
    }
});

// GET /api/moderation/history — решения модераторов, новые сверху
router.get("/history", (req, res) => {
    try {
        const history = db.prepare(`
            SELECT l.id, l.decision, l.comment, l.created_at AS createdAt,
                   r.id AS routeId, r.title, r.status AS currentStatus,
                   m.username AS moderator,
                   a.username AS author
              FROM moderation_log l
              JOIN routes r ON r.id = l.route_id
              JOIN users m ON m.id = l.moderator_id
              JOIN users a ON a.id = r.user_id
             ORDER BY l.created_at DESC, l.id DESC
             LIMIT 200
        `).all();

        res.json({ history });
    } catch (error) {
        console.error("Ошибка истории модерации:", error);
        res.status(500).json({ error: "Не удалось загрузить историю" });
    }
});

// GET /api/moderation/routes/:id — маршрут целиком (в любом статусе)
router.get("/routes/:id", (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;

    try {
        const route = db.prepare(`
            SELECT r.id, r.title, r.description, r.city, r.category,
                   r.duration_minutes AS duration, r.status, r.image_url AS image,
                   r.moderation_comment AS moderationComment,
                   r.created_at AS createdAt,
                   u.id AS authorId, u.username AS author
              FROM routes r
              JOIN users u ON u.id = r.user_id
             WHERE r.id = ?
        `).get(id);

        if (!route) {
            return res.status(404).json({ error: "Маршрут не найден" });
        }

        const points = db.prepare(`
            SELECT sort_order AS "order", title, address, gis_url AS gisUrl,
                   latitude, longitude
              FROM route_points WHERE route_id = ? ORDER BY sort_order
        `).all(id);

        const tags = db.prepare("SELECT tag FROM route_tags WHERE route_id = ? ORDER BY tag")
            .all(id).map((row) => row.tag);

        const decisions = db.prepare(`
            SELECT l.decision, l.comment, l.created_at AS createdAt, m.username AS moderator
              FROM moderation_log l
              JOIN users m ON m.id = l.moderator_id
             WHERE l.route_id = ?
             ORDER BY l.created_at DESC, l.id DESC
        `).all(id);

        res.json({ route: { ...route, points, tags, decisions } });
    } catch (error) {
        console.error("Ошибка загрузки маршрута для модерации:", error);
        res.status(500).json({ error: "Не удалось загрузить маршрут" });
    }
});

// Решение по маршруту: меняет статус и записывает его в историю
function decide(decision) {
    return (req, res) => {
        const id = parseId(req, res);
        if (id === null) return;

        const raw = req.body && req.body.comment;
        const comment = typeof raw === "string" ? raw.trim().slice(0, 500) : "";

        try {
            const route = db.prepare("SELECT status FROM routes WHERE id = ?").get(id);

            if (!route) {
                return res.status(404).json({ error: "Маршрут не найден" });
            }

            if (route.status !== "pending") {
                return res.status(409).json({ error: "Этот маршрут уже проверен" });
            }

            db.transaction(() => {
                db.prepare("UPDATE routes SET status = ?, moderation_comment = ? WHERE id = ?")
                    .run(decision, comment || null, id);

                db.prepare(`
                    INSERT INTO moderation_log (route_id, moderator_id, decision, comment)
                    VALUES (?, ?, ?, ?)
                `).run(id, req.user.id, decision, comment || null);
            })();

            if (decision === "approved") scheduleMl();

            res.json({
                message: decision === "approved" ? "Маршрут опубликован" : "Маршрут отклонён",
                status: decision
            });
        } catch (error) {
            console.error("Ошибка модерации:", error);
            res.status(500).json({ error: "Не удалось сохранить решение" });
        }
    };
}

router.post("/routes/:id/approve", decide("approved"));
router.post("/routes/:id/reject", decide("rejected"));

// ---------- Блокировка пользователей ----------

function parseUserId(req, res) {
    const id = Number.parseInt(req.params.id, 10);

    if (!Number.isInteger(id) || id < 1) {
        res.status(400).json({ error: "Некорректный номер пользователя" });
        return null;
    }

    return id;
}

// GET /api/moderation/users?q=имя&banned=1 — обычные пользователи (не модераторы)
router.get("/users", (req, res) => {
    try {
        const query = req.query || {};
        const q = typeof query.q === "string" ? query.q.trim().slice(0, 50) : "";
        const onlyBanned = query.banned === "1";

        const users = db.prepare(`
            SELECT u.id, u.username, u.avatar, u.created_at AS createdAt,
                   u.banned_at AS bannedAt, u.ban_reason AS banReason,
                   (SELECT COUNT(*) FROM routes r WHERE r.user_id = u.id) AS routesCount,
                   (SELECT COUNT(*) FROM ratings x WHERE x.user_id = u.id) AS ratingsCount
              FROM users u
             WHERE u.role = 'user'
               AND u.username NOT IN ('CityRoutes')
               AND u.username NOT LIKE 'demo\\_%' ESCAPE '\\'
               AND (? = '' OR u.username LIKE '%' || ? || '%')
               AND (? = 0 OR u.banned_at IS NOT NULL)
             ORDER BY (u.banned_at IS NULL), u.created_at DESC, u.id DESC
             LIMIT 30
        `).all(q, q, onlyBanned ? 1 : 0);

        res.json({ users });
    } catch (error) {
        console.error("Ошибка списка пользователей:", error);
        res.status(500).json({ error: "Не удалось загрузить пользователей" });
    }
});

// GET /api/moderation/users/:id — профиль пользователя: данные, его маршруты, блокировки
router.get("/users/:id", (req, res) => {
    const id = parseUserId(req, res);
    if (id === null) return;

    try {
        const user = db.prepare(`
            SELECT id, username, avatar, role, created_at AS createdAt,
                   banned_at AS bannedAt, ban_reason AS banReason
              FROM users WHERE id = ? AND role = 'user'
        `).get(id);

        if (!user) return res.status(404).json({ error: "Пользователь не найден" });

        const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`).get(id).n;

        const routes = db.prepare(`
            SELECT id, title, category, status, created_at AS createdAt
              FROM routes WHERE user_id = ? ORDER BY id DESC LIMIT 50
        `).all(id);

        const bans = db.prepare(`
            SELECT l.action, l.reason, l.created_at AS createdAt, m.username AS moderator
              FROM user_ban_log l JOIN users m ON m.id = l.moderator_id
             WHERE l.user_id = ? ORDER BY l.created_at DESC, l.id DESC
        `).all(id);

        res.json({
            user: { ...user, ratingsCount: count("ratings"), favoritesCount: count("favorites") },
            routes,
            bans
        });
    } catch (error) {
        console.error("Ошибка профиля пользователя:", error);
        res.status(500).json({ error: "Не удалось загрузить профиль пользователя" });
    }
});

// GET /api/moderation/ban-log — история блокировок
router.get("/ban-log", (req, res) => {
    try {
        const log = db.prepare(`
            SELECT l.id, l.action, l.reason, l.created_at AS createdAt,
                   u.username AS user, m.username AS moderator
              FROM user_ban_log l
              JOIN users u ON u.id = l.user_id
              JOIN users m ON m.id = l.moderator_id
             ORDER BY l.created_at DESC, l.id DESC
             LIMIT 100
        `).all();

        res.json({ log });
    } catch (error) {
        console.error("Ошибка истории блокировок:", error);
        res.status(500).json({ error: "Не удалось загрузить историю блокировок" });
    }
});

// POST /api/moderation/users/:id/ban { reason } — заблокировать (причина обязательна)
router.post("/users/:id/ban", (req, res) => {
    const id = parseUserId(req, res);
    if (id === null) return;

    const raw = req.body && req.body.reason;
    const reason = typeof raw === "string" ? raw.trim().slice(0, 300) : "";

    if (reason.length < 3) {
        return res.status(400).json({ error: "Укажи причину блокировки (минимум 3 символа)" });
    }

    try {
        const user = db.prepare("SELECT id, role, banned_at FROM users WHERE id = ?").get(id);

        if (!user) return res.status(404).json({ error: "Пользователь не найден" });

        if (user.role === "moderator" || user.id === req.user.id) {
            return res.status(403).json({ error: "Модератора заблокировать нельзя" });
        }

        if (user.banned_at) {
            return res.status(409).json({ error: "Пользователь уже заблокирован" });
        }

        db.transaction(() => {
            db.prepare("UPDATE users SET banned_at = CURRENT_TIMESTAMP, ban_reason = ? WHERE id = ?")
                .run(reason, id);
            // Все открытые сессии закрываются сразу
            db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
            db.prepare(`
                INSERT INTO user_ban_log (user_id, moderator_id, action, reason)
                VALUES (?, ?, 'ban', ?)
            `).run(id, req.user.id, reason);
        })();

        res.json({ message: "Пользователь заблокирован" });
    } catch (error) {
        console.error("Ошибка блокировки:", error);
        res.status(500).json({ error: "Не удалось заблокировать пользователя" });
    }
});

// POST /api/moderation/users/:id/unban — разблокировать
router.post("/users/:id/unban", (req, res) => {
    const id = parseUserId(req, res);
    if (id === null) return;

    try {
        const user = db.prepare("SELECT id, banned_at FROM users WHERE id = ?").get(id);

        if (!user) return res.status(404).json({ error: "Пользователь не найден" });

        if (!user.banned_at) {
            return res.status(409).json({ error: "Пользователь не заблокирован" });
        }

        db.transaction(() => {
            db.prepare("UPDATE users SET banned_at = NULL, ban_reason = NULL WHERE id = ?").run(id);
            db.prepare(`
                INSERT INTO user_ban_log (user_id, moderator_id, action)
                VALUES (?, ?, 'unban')
            `).run(id, req.user.id);
        })();

        res.json({ message: "Пользователь разблокирован" });
    } catch (error) {
        console.error("Ошибка разблокировки:", error);
        res.status(500).json({ error: "Не удалось разблокировать пользователя" });
    }
});

// ---------- Модерация отзывов ----------

// GET /api/moderation/counts — сколько ждёт проверки (для цифр на вкладках)
router.get("/counts", (req, res) => {
    try {
        res.json({
            queue: db.prepare("SELECT COUNT(*) AS n FROM routes WHERE status = 'pending'").get().n,
            reviews: db.prepare("SELECT COUNT(*) AS n FROM reviews WHERE status = 'pending'").get().n
        });
    } catch (error) {
        console.error("Ошибка счётчиков модерации:", error);
        res.status(500).json({ error: "Не удалось загрузить данные" });
    }
});

// GET /api/moderation/reviews — отзывы на проверке и последние решения
router.get("/reviews", (req, res) => {
    try {
        const select = `
            SELECT v.id, v.text, v.status, v.moderation_comment AS comment,
                   v.created_at AS createdAt, v.moderated_at AS moderatedAt,
                   r.id AS routeId, r.title AS routeTitle,
                   u.id AS authorId, u.username AS author,
                   m.username AS moderator
              FROM reviews v
              JOIN routes r ON r.id = v.route_id
              JOIN users u ON u.id = v.user_id
              LEFT JOIN users m ON m.id = v.moderator_id
        `;

        const pending = db.prepare(`${select} WHERE v.status = 'pending' ORDER BY v.updated_at ASC, v.id ASC`).all();
        const decided = db.prepare(`${select} WHERE v.status <> 'pending' ORDER BY v.moderated_at DESC, v.id DESC LIMIT 50`).all();

        res.json({ pending, decided });
    } catch (error) {
        console.error("Ошибка списка отзывов:", error);
        res.status(500).json({ error: "Не удалось загрузить отзывы" });
    }
});

function decideReview(decision) {
    return (req, res) => {
        const id = Number.parseInt(req.params.id, 10);

        if (!Number.isInteger(id) || id < 1) {
            return res.status(400).json({ error: "Некорректный номер отзыва" });
        }

        const raw = req.body && req.body.comment;
        const comment = typeof raw === "string" ? raw.trim().slice(0, 500) : "";

        try {
            const review = db.prepare("SELECT status FROM reviews WHERE id = ?").get(id);

            if (!review) return res.status(404).json({ error: "Отзыв не найден" });

            if (review.status !== "pending") {
                return res.status(409).json({ error: "Этот отзыв уже проверен" });
            }

            db.prepare(`
                UPDATE reviews
                   SET status = ?, moderation_comment = ?, moderator_id = ?,
                       moderated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
            `).run(decision, comment || null, req.user.id, id);

            res.json({
                message: decision === "approved" ? "Отзыв опубликован" : "Отзыв отклонён",
                status: decision
            });
        } catch (error) {
            console.error("Ошибка модерации отзыва:", error);
            res.status(500).json({ error: "Не удалось сохранить решение" });
        }
    };
}

router.post("/reviews/:id/approve", decideReview("approved"));
router.post("/reviews/:id/reject", decideReview("rejected"));

module.exports = router;
