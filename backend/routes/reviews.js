const express = require("express");
const db = require("../database/db");
const { optionalAuth, requireAuth, forbidModerator } = require("../middleware/auth");

const router = express.Router();

const MIN_LENGTH = 10;
const MAX_LENGTH = 1000;
const MAX_PENDING_PER_USER = 5;

function parseId(req, res) {
    const id = Number.parseInt(req.params.id, 10);

    if (!Number.isInteger(id) || id < 1) {
        res.status(400).json({ error: "Некорректный номер маршрута" });
        return null;
    }

    return id;
}

function findApprovedRoute(id) {
    return db.prepare("SELECT id, user_id FROM routes WHERE id = ? AND status = 'approved'").get(id);
}

// Убираем лишние пробелы и пустые строки; текст всегда выводится на сайте как обычный текст
function cleanText(value) {
    if (typeof value !== "string") return "";

    return value.replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

function formatReview(row) {
    return {
        id: row.id,
        text: row.text,
        status: row.status,
        moderationComment: row.moderation_comment || null,
        author: row.username,
        rating: row.rating ?? null,
        createdAt: row.created_at
    };
}

const REVIEW_SELECT = `
    SELECT v.id, v.text, v.status, v.moderation_comment, v.created_at, u.username,
           (SELECT x.rating FROM ratings x WHERE x.user_id = v.user_id AND x.route_id = v.route_id) AS rating
      FROM reviews v
      JOIN users u ON u.id = v.user_id
`;

// GET /api/reviews/route/:id — опубликованные отзывы маршрута и (если вошёл) свой отзыв
router.get("/route/:id", optionalAuth, (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;

    try {
        const route = findApprovedRoute(id);
        if (!route) return res.status(404).json({ error: "Маршрут не найден" });

        // Отзывы заблокированных пользователей не показываются
        const reviews = db.prepare(`
            ${REVIEW_SELECT}
             WHERE v.route_id = ? AND v.status = 'approved' AND u.banned_at IS NULL
             ORDER BY v.created_at DESC, v.id DESC
             LIMIT 100
        `).all(id).map(formatReview);

        let mine = null;
        const canReview = Boolean(req.user) && req.user.role !== "moderator" && route.user_id !== req.user.id;

        if (req.user) {
            const row = db.prepare(`${REVIEW_SELECT} WHERE v.route_id = ? AND v.user_id = ?`).get(id, req.user.id);
            mine = row ? formatReview(row) : null;
        }

        res.json({ reviews, mine, canReview, limits: { min: MIN_LENGTH, max: MAX_LENGTH } });
    } catch (error) {
        console.error("Ошибка загрузки отзывов:", error);
        res.status(500).json({ error: "Не удалось загрузить отзывы" });
    }
});

// POST /api/reviews/route/:id { text } — оставить или изменить свой отзыв (уходит на проверку)
router.post("/route/:id", requireAuth, forbidModerator, (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;

    const text = cleanText(req.body && req.body.text);

    if (text.length < MIN_LENGTH || text.length > MAX_LENGTH) {
        return res.status(400).json({
            error: `Отзыв должен быть от ${MIN_LENGTH} до ${MAX_LENGTH} символов`
        });
    }

    try {
        const route = findApprovedRoute(id);
        if (!route) return res.status(404).json({ error: "Маршрут не найден" });

        if (route.user_id === req.user.id) {
            return res.status(403).json({ error: "Нельзя оставлять отзыв на собственный маршрут" });
        }

        const existing = db.prepare("SELECT id FROM reviews WHERE user_id = ? AND route_id = ?")
            .get(req.user.id, id);

        if (!existing) {
            const pending = db.prepare(
                "SELECT COUNT(*) AS n FROM reviews WHERE user_id = ? AND status = 'pending'"
            ).get(req.user.id).n;

            if (pending >= MAX_PENDING_PER_USER) {
                return res.status(429).json({
                    error: "Слишком много отзывов на проверке — дождись решения модератора"
                });
            }

            db.prepare("INSERT INTO reviews (user_id, route_id, text) VALUES (?, ?, ?)")
                .run(req.user.id, id, text);
        } else {
            // Изменённый отзыв снова проверяется модератором
            db.prepare(`
                UPDATE reviews
                   SET text = ?, status = 'pending', moderation_comment = NULL,
                       moderator_id = NULL, moderated_at = NULL, updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
            `).run(text, existing.id);
        }

        const row = db.prepare(`${REVIEW_SELECT} WHERE v.route_id = ? AND v.user_id = ?`).get(id, req.user.id);

        res.status(existing ? 200 : 201).json({
            message: "Отзыв отправлен на модерацию",
            review: formatReview(row)
        });
    } catch (error) {
        console.error("Ошибка сохранения отзыва:", error);
        res.status(500).json({ error: "Не удалось сохранить отзыв" });
    }
});

// DELETE /api/reviews/route/:id — удалить свой отзыв
router.delete("/route/:id", requireAuth, (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;

    try {
        db.prepare("DELETE FROM reviews WHERE user_id = ? AND route_id = ?").run(req.user.id, id);
        res.json({ message: "Отзыв удалён" });
    } catch (error) {
        console.error("Ошибка удаления отзыва:", error);
        res.status(500).json({ error: "Не удалось удалить отзыв" });
    }
});

module.exports = router;
