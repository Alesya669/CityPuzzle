const express = require("express");
const db = require("../database/db");
const { requireModerator } = require("../middleware/auth");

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

module.exports = router;
