// Алгоритмы рекомендаций. Здесь только чистые функции без доступа к базе:
// их легко проверять тестами (tests/ranking.test.js).

// ---------- 1. Популярность ----------
//
//   B  — взвешенная средняя оценка (байесовская): одна пятёрка не делает маршрут лучшим.
//        B = (n·R + m·C) / (n + m),  где R — средняя оценка маршрута, n — число оценок,
//        C — средняя оценка по всем маршрутам, m — «вес» этой средней (PRIOR_WEIGHT).
//   E  — вовлечённость: (оценки + добавления в избранное) / максимум среди маршрутов.
//   G  — вес данных 2ГИС (число оценок мест), нужен только чтобы развести равные значения,
//        пока пользователи не оставили своих оценок.
//
//   popularity = 0.60·(B / 5) + 0.35·E + 0.05·G
const PRIOR_WEIGHT = 3;
const DEFAULT_PRIOR = 4.0;
const WEIGHTS = { rating: 0.6, engagement: 0.35, gis: 0.05 };

// items: [{ id, ratingAvg|null, ratingCount, favorites, gisWeight }]  →  Map<id, score>
function popularityScores(items) {
    let ratingSum = 0;
    let ratingTotal = 0;

    for (const item of items) {
        if (item.ratingCount > 0) {
            ratingSum += item.ratingAvg * item.ratingCount;
            ratingTotal += item.ratingCount;
        }
    }

    const globalAverage = ratingTotal > 0 ? ratingSum / ratingTotal : DEFAULT_PRIOR;
    const maxEngagement = Math.max(0, ...items.map((i) => i.ratingCount + i.favorites));
    const maxGis = Math.max(0, ...items.map((i) => i.gisWeight));
    const scores = new Map();

    for (const item of items) {
        const bayes = item.ratingCount > 0
            ? (item.ratingCount * item.ratingAvg + PRIOR_WEIGHT * globalAverage) /
              (item.ratingCount + PRIOR_WEIGHT)
            : globalAverage;

        const engagement = maxEngagement > 0
            ? (item.ratingCount + item.favorites) / maxEngagement
            : 0;
        const gis = maxGis > 0 ? item.gisWeight / maxGis : 0;

        const score =
            WEIGHTS.rating * (bayes / 5) +
            WEIGHTS.engagement * engagement +
            WEIGHTS.gis * gis;

        scores.set(item.id, Math.round(score * 10000) / 10000);
    }

    return scores;
}

// ---------- 2. Коллаборативная фильтрация по схожим пользователям ----------
//
// «Понравился» = маршрут в избранном ИЛИ оценка 4–5.
//
// Схожесть пользователей A и B — коэффициент Жаккара их множеств «понравившегося»:
//     sim(A, B) = |L(A) ∩ L(B)| / |L(A) ∪ L(B)|
//
// Маршрут r, который A ещё не знает, получает баллы от каждого пользователя B,
// которому он понравился:
//     score(r) = Σ sim(A, B)  по всем B ≠ A, у которых r ∈ L(B)
function jaccard(a, b) {
    let common = 0;
    for (const value of a) if (b.has(value)) common++;

    const union = a.size + b.size - common;
    return union === 0 ? 0 : common / union;
}

// likesByUser: Map<userId, Set<routeId>>; interacted: Set<routeId> (уже оценено/сохранено);
// candidates: Set<routeId> (что вообще можно рекомендовать).
// Возвращает [{ routeId, score, because: [routeId, ...] }] по убыванию score.
// because — маршруты, понравившиеся и вам, и «похожим» пользователям (объяснение).
function collaborativeRecommendations({ userId, likesByUser, interacted, candidates }) {
    const mine = likesByUser.get(userId);
    if (!mine || mine.size === 0) return [];

    const scores = new Map();
    const reasons = new Map(); // routeId -> Map<общий маршрут, суммарный вес>

    for (const [otherId, theirs] of likesByUser) {
        if (otherId === userId) continue;

        const similarity = jaccard(mine, theirs);
        if (similarity === 0) continue;

        const shared = [...theirs].filter((routeId) => mine.has(routeId));

        for (const routeId of theirs) {
            if (interacted.has(routeId) || !candidates.has(routeId)) continue;

            scores.set(routeId, (scores.get(routeId) || 0) + similarity);

            if (!reasons.has(routeId)) reasons.set(routeId, new Map());
            for (const sharedId of shared) {
                const weights = reasons.get(routeId);
                weights.set(sharedId, (weights.get(sharedId) || 0) + similarity);
            }
        }
    }

    return [...scores.entries()]
        .sort((a, b) => b[1] - a[1] || a[0] - b[0])
        .map(([routeId, score]) => ({
            routeId,
            score: Math.round(score * 1000) / 1000,
            because: [...reasons.get(routeId).entries()]
                .sort((a, b) => b[1] - a[1] || a[0] - b[0])
                .map(([sharedId]) => sharedId)
        }));
}

module.exports = {
    PRIOR_WEIGHT, DEFAULT_PRIOR, WEIGHTS,
    popularityScores, jaccard, collaborativeRecommendations
};
