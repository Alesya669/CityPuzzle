const { popularityScores } = require("./ranking");

// Рейтинг маршрута: средняя оценка пользователей, а если их ещё нет —
// средневзвешенный рейтинг точек из 2ГИС.
const ROUTE_SELECT = `
    SELECT
        r.id, r.user_id, r.title, r.description, r.city, r.category,
        r.duration_minutes AS duration,
        r.distance_km AS distance,
        r.image_url AS image,
        (SELECT COUNT(*) FROM route_points p WHERE p.route_id = r.id) AS points_count,
        (SELECT COUNT(*) FROM ratings x WHERE x.route_id = r.id) AS user_ratings_count,
        (SELECT AVG(x.rating) FROM ratings x WHERE x.route_id = r.id) AS user_rating,
        (SELECT SUM(p.rating_2gis * p.ratings_count_2gis) * 1.0 / SUM(p.ratings_count_2gis)
           FROM route_points p
          WHERE p.route_id = r.id AND p.rating_2gis IS NOT NULL
            AND p.ratings_count_2gis > 0) AS gis_rating,
        (SELECT COALESCE(SUM(p.ratings_count_2gis), 0)
           FROM route_points p WHERE p.route_id = r.id) AS gis_weight,
        (SELECT COUNT(*) FROM favorites f WHERE f.route_id = r.id) AS favorites_count
    FROM routes r
`;

// popularity — готовая оценка популярности (считается сразу для всех маршрутов, см. ranking.js)
function formatRoute(row, isFavorite = false, popularity = 0) {
    const hasUserRating = row.user_ratings_count > 0;
    const rating = hasUserRating ? row.user_rating : row.gis_rating;

    return {
        id: row.id,
        title: row.title,
        description: row.description,
        city: row.city,
        category: row.category || "Прогулка",
        duration: row.duration,
        distance: row.distance,
        image: row.image,
        pointsCount: row.points_count,
        // Средняя оценка = сумма оценок / число оценок. Пока пользователей нет, показываем рейтинг 2ГИС
        rating: rating === null ? null : Math.round(rating * 10) / 10,
        ratingSource: hasUserRating ? "users" : "2gis",
        userRatingsCount: row.user_ratings_count,
        favoritesCount: row.favorites_count,
        popularity,
        isFavorite
    };
}

// Форматирует набор маршрутов и считает их популярность относительно друг друга
function formatRoutes(rows, favorites = new Set()) {
    const scores = popularityScores(rows.map(toRankingItem));

    return rows.map((row) => formatRoute(row, favorites.has(row.id), scores.get(row.id)));
}

function toRankingItem(row) {
    return {
        id: row.id,
        ratingAvg: row.user_rating,
        ratingCount: row.user_ratings_count,
        favorites: row.favorites_count,
        gisWeight: row.gis_weight
    };
}

module.exports = { ROUTE_SELECT, formatRoute, formatRoutes, toRankingItem };
