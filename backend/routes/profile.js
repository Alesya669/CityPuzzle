const express = require("express");
const bcrypt = require("bcryptjs");
const db = require("../database/db");
const { requireAuth, readToken, hashToken } = require("../middleware/auth");
const { ROUTE_SELECT, formatRoute } = require("../services/routes");
const { INTERESTS } = require("../services/interests");
const { schedule: scheduleMl } = require("../services/mlRunner");

const router = express.Router();

// Аватар хранится в базе как маленькая картинка (её сжимает браузер до 256×256)
const AVATAR_PATTERN = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const AVATAR_MAX_LENGTH = 200000;

function publicUser(row) {
    return {
        id: row.id,
        username: row.username,
        email: row.email,
        role: row.role,
        avatar: row.avatar || null,
        createdAt: row.created_at
    };
}

// GET /api/profile — данные профиля, избранное, оценки и свои маршруты
router.get("/", requireAuth, (req, res) => {
    try {
        const userId = req.user.id;

        const user = db.prepare(`
            SELECT id, username, email, role, avatar, created_at
              FROM users WHERE id = ?
        `).get(userId);

        const favorites = db.prepare(`
            ${ROUTE_SELECT}
            WHERE r.status = 'approved'
              AND r.id IN (SELECT route_id FROM favorites WHERE user_id = ?)
            ORDER BY (SELECT f.created_at FROM favorites f
                       WHERE f.user_id = ? AND f.route_id = r.id) DESC, r.id DESC
        `).all(userId, userId).map((row) => formatRoute(row, true));

        const ratings = db.prepare(`
            SELECT x.rating, x.created_at AS ratedAt,
                   r.id, r.title, r.city, r.category, r.image_url AS image
              FROM ratings x
              JOIN routes r ON r.id = x.route_id
             WHERE x.user_id = ? AND r.status = 'approved'
             ORDER BY x.created_at DESC, x.id DESC
        `).all(userId);

        const myRoutes = db.prepare(`
            SELECT r.id, r.title, r.city, r.category, r.status,
                   r.moderation_comment AS moderationComment,
                   r.created_at AS createdAt, r.image_url AS image,
                   (SELECT COUNT(*) FROM route_points p WHERE p.route_id = r.id) AS pointsCount
              FROM routes r
             WHERE r.user_id = ?
             ORDER BY r.id DESC
        `).all(userId);

        const reviews = db.prepare(`
            SELECT v.id, v.text, v.status, v.moderation_comment AS moderationComment,
                   v.created_at AS createdAt, r.id AS routeId, r.title
              FROM reviews v JOIN routes r ON r.id = v.route_id
             WHERE v.user_id = ?
             ORDER BY v.updated_at DESC, v.id DESC
        `).all(userId);

        const interests = db.prepare("SELECT interest FROM user_interests WHERE user_id = ? ORDER BY interest")
            .all(userId).map((row) => row.interest);

        res.json({ user: publicUser(user), favorites, ratings, myRoutes, interests, reviews });
    } catch (error) {
        console.error("Ошибка загрузки профиля:", error);
        res.status(500).json({ error: "Не удалось загрузить профиль" });
    }
});

// PUT /api/profile/interests { interests: [...] } — выбранные интересы (для холодного старта ML)
router.put("/interests", requireAuth, (req, res) => {
    const list = req.body && req.body.interests;

    if (
        !Array.isArray(list) ||
        list.length > INTERESTS.length ||
        !list.every((item) => typeof item === "string" && INTERESTS.includes(item))
    ) {
        return res.status(400).json({ error: "Выбери интересы из списка" });
    }

    try {
        const unique = [...new Set(list)];

        db.transaction(() => {
            db.prepare("DELETE FROM user_interests WHERE user_id = ?").run(req.user.id);
            const insert = db.prepare("INSERT INTO user_interests (user_id, interest) VALUES (?, ?)");
            for (const interest of unique) insert.run(req.user.id, interest);
        })();

        scheduleMl();
        res.json({ interests: unique.sort() });
    } catch (error) {
        console.error("Ошибка сохранения интересов:", error);
        res.status(500).json({ error: "Не удалось сохранить интересы" });
    }
});

// GET /api/profile/routes/:id — свой маршрут целиком (для формы редактирования)
router.get("/routes/:id", requireAuth, (req, res) => {
    const id = Number.parseInt(req.params.id, 10);

    if (!Number.isInteger(id) || id < 1) {
        return res.status(400).json({ error: "Некорректный номер маршрута" });
    }

    try {
        const route = db.prepare(`
            SELECT id, title, description, category, duration_minutes AS duration,
                   image_url AS image, status, moderation_comment AS moderationComment
              FROM routes WHERE id = ? AND user_id = ?
        `).get(id, req.user.id);

        if (!route) {
            return res.status(404).json({ error: "Маршрут не найден" });
        }

        const points = db.prepare(`
            SELECT title, gis_url AS gisUrl FROM route_points
             WHERE route_id = ? ORDER BY sort_order
        `).all(id);

        const tags = db.prepare("SELECT tag FROM route_tags WHERE route_id = ? ORDER BY tag")
            .all(id).map((row) => row.tag);

        res.json({ route: { ...route, points, tags } });
    } catch (error) {
        console.error("Ошибка загрузки маршрута:", error);
        res.status(500).json({ error: "Не удалось загрузить маршрут" });
    }
});

// PATCH /api/profile — изменить имя и/или аватар (avatar: null — убрать)
router.patch("/", requireAuth, (req, res) => {
    const body = req.body || {};
    const updates = [];
    const values = [];

    if (body.username !== undefined) {
        const username = typeof body.username === "string" ? body.username.trim() : "";

        if (username.length < 3 || username.length > 30) {
            return res.status(400).json({
                error: "Имя пользователя — от 3 до 30 символов"
            });
        }

        updates.push("username = ?");
        values.push(username);
    }

    if (body.avatar !== undefined) {
        if (body.avatar !== null) {
            if (
                typeof body.avatar !== "string" ||
                body.avatar.length > AVATAR_MAX_LENGTH ||
                !AVATAR_PATTERN.test(body.avatar)
            ) {
                return res.status(400).json({
                    error: "Аватар должен быть картинкой JPEG, PNG или WebP небольшого размера"
                });
            }
        }

        updates.push("avatar = ?");
        values.push(body.avatar);
    }

    if (updates.length === 0) {
        return res.status(400).json({ error: "Нечего менять" });
    }

    try {
        db.prepare(`UPDATE users SET ${updates.join(", ")} WHERE id = ?`)
            .run(...values, req.user.id);

        const user = db.prepare(`
            SELECT id, username, email, role, avatar, created_at
              FROM users WHERE id = ?
        `).get(req.user.id);

        res.json({ message: "Профиль обновлён", user: publicUser(user) });
    } catch (error) {
        if (
            error.code === "SQLITE_CONSTRAINT_UNIQUE" ||
            /UNIQUE constraint failed/.test(String(error.message))
        ) {
            return res.status(409).json({ error: "Такое имя пользователя уже занято" });
        }

        console.error("Ошибка обновления профиля:", error);
        res.status(500).json({ error: "Не удалось обновить профиль" });
    }
});

// POST /api/profile/password — смена пароля; остальные устройства разлогиниваются
router.post("/password", requireAuth, async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};

    if (typeof currentPassword !== "string" || typeof newPassword !== "string" || !currentPassword) {
        return res.status(400).json({ error: "Введи текущий и новый пароль" });
    }

    if (newPassword.length < 8) {
        return res.status(400).json({ error: "Новый пароль должен содержать минимум 8 символов" });
    }

    try {
        const row = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(req.user.id);
        const matches = await bcrypt.compare(currentPassword, row.password_hash);

        if (!matches) {
            return res.status(403).json({ error: "Текущий пароль указан неверно" });
        }

        db.prepare("UPDATE users SET password_hash = ? WHERE id = ?")
            .run(bcrypt.hashSync(newPassword, 10), req.user.id);

        db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?")
            .run(req.user.id, hashToken(readToken(req)));

        res.json({ message: "Пароль изменён" });
    } catch (error) {
        console.error("Ошибка смены пароля:", error);
        res.status(500).json({ error: "Не удалось сменить пароль" });
    }
});

module.exports = router;
