const express = require("express");
const db = require("../database/db");
const { optionalAuth, requireAuth } = require("../middleware/auth");
const { ROUTE_SELECT, formatRoute, toRankingItem } = require("../services/routes");
const { popularityScores, collaborativeRecommendations } = require("../services/ranking");

const router = express.Router();

const DEFAULT_LIMIT = 6;
const MAX_LIMIT = 20;

function parseLimit(req) {
    const value = Number.parseInt(req.query && req.query.limit, 10);
    return Number.isInteger(value) && value > 0 ? Math.min(value, MAX_LIMIT) : DEFAULT_LIMIT;
}

function approvedRows() {
    return db.prepare(`${ROUTE_SELECT} WHERE r.status = 'approved' ORDER BY r.id`).all();
}

// «Понравился» = маршрут в избранном ИЛИ оценка 4–5 (только одобренные маршруты)
function loadLikes() {
    const likes = new Map();

    const rows = db.prepare(`
        SELECT l.user_id, l.route_id
          FROM (
              SELECT user_id, route_id FROM favorites
              UNION
              SELECT user_id, route_id FROM ratings WHERE rating >= 4
          ) l
          JOIN routes r ON r.id = l.route_id AND r.status = 'approved'
    `).all();

    for (const row of rows) {
        if (!likes.has(row.user_id)) likes.set(row.user_id, new Set());
        likes.get(row.user_id).add(row.route_id);
    }

    return likes;
}

// Маршруты, с которыми пользователь уже «знаком»: оценил, сохранил или сам автор
function loadInteracted(userId) {
    const ids = db.prepare(`
        SELECT route_id FROM favorites WHERE user_id = ?
        UNION
        SELECT route_id FROM ratings WHERE user_id = ?
        UNION
        SELECT id FROM routes WHERE user_id = ?
    `).all(userId, userId, userId).map((row) => row.route_id ?? row.id);

    return new Set(ids);
}

function favoritesOf(userId) {
    return new Set(
        db.prepare("SELECT route_id FROM favorites WHERE user_id = ?")
            .all(userId).map((row) => row.route_id)
    );
}

// 6.1. GET /api/recommendations/popular — самые популярные маршруты
router.get("/popular", optionalAuth, (req, res) => {
    try {
        const rows = approvedRows();
        const scores = popularityScores(rows.map(toRankingItem));
        const favorites = req.user ? favoritesOf(req.user.id) : new Set();

        const routes = rows
            .map((row) => ({
                ...formatRoute(row, favorites.has(row.id), scores.get(row.id)),
                reason: "popular"
            }))
            .sort((a, b) => b.popularity - a.popularity || a.id - b.id)
            .slice(0, parseLimit(req));

        res.json({ routes });
    } catch (error) {
        console.error("Ошибка популярных маршрутов:", error);
        res.status(500).json({ error: "Не удалось загрузить популярные маршруты" });
    }
});

// 6.2. GET /api/recommendations/for-you — рекомендации по схожим пользователям.
// Если персональных рекомендаций не хватает, список добирается популярными.
router.get("/for-you", requireAuth, (req, res) => {
    try {
        const limit = parseLimit(req);
        const rows = approvedRows();
        const scores = popularityScores(rows.map(toRankingItem));
        const favorites = favoritesOf(req.user.id);
        const byId = new Map(rows.map((row) => [row.id, row]));
        const card = (row, extra) => ({
            ...formatRoute(row, favorites.has(row.id), scores.get(row.id)),
            ...extra
        });

        const interacted = loadInteracted(req.user.id);
        const candidates = new Set(rows.map((row) => row.id).filter((id) => !interacted.has(id)));
        const likesByUser = loadLikes();

        const similar = collaborativeRecommendations({
            userId: req.user.id, likesByUser, interacted, candidates
        });

        const picked = new Set();
        const result = [];

        for (const item of similar.slice(0, limit)) {
            picked.add(item.routeId);
            result.push(card(byId.get(item.routeId), {
                reason: "similar",
                score: item.score,
                because: item.because.slice(0, 2).map((id) => byId.get(id).title)
            }));
        }

        const personalized = result.length;

        // Добор популярными, которые пользователь ещё не видел
        const popularRest = rows
            .filter((row) => candidates.has(row.id) && !picked.has(row.id))
            .sort((a, b) => scores.get(b.id) - scores.get(a.id) || a.id - b.id);

        for (const row of popularRest) {
            if (result.length >= limit) break;
            result.push(card(row, { reason: "popular", score: null, because: [] }));
        }

        res.json({
            routes: result,
            personalized,
            hasLikes: (likesByUser.get(req.user.id) || new Set()).size > 0
        });
    } catch (error) {
        console.error("Ошибка персональных рекомендаций:", error);
        res.status(500).json({ error: "Не удалось загрузить рекомендации" });
    }
});

module.exports = router;
