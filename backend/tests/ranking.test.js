// Запуск из папки backend:  node tests/ranking.test.js
const assert = require("node:assert/strict");
const {
    popularityScores, jaccard, collaborativeRecommendations, DEFAULT_PRIOR
} = require("../services/ranking");

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
}

console.log("Коэффициент Жаккара");
test("одинаковые множества → 1", () => assert.equal(jaccard(new Set([1, 2]), new Set([1, 2])), 1));
test("нет общих → 0", () => assert.equal(jaccard(new Set([1]), new Set([2])), 0));
test("{1,2} и {2,3} → 1/3", () =>
    assert.ok(Math.abs(jaccard(new Set([1, 2]), new Set([2, 3])) - 1 / 3) < 1e-9));
test("пустые множества → 0", () => assert.equal(jaccard(new Set(), new Set()), 0));

console.log("Коллаборативная фильтрация");
// Пример из ТЗ: A нравится AB; B нравятся AB и C → A рекомендуется C
const AB = 1, C = 2, D = 3;
test("пример из ТЗ: A получает маршрут C", () => {
    const likes = new Map([
        ["A", new Set([AB])],
        ["B", new Set([AB, C])]
    ]);
    const result = collaborativeRecommendations({
        userId: "A", likesByUser: likes, interacted: new Set([AB]), candidates: new Set([C, D])
    });

    assert.equal(result.length, 1);
    assert.equal(result[0].routeId, C);
    assert.equal(result[0].score, 0.5);          // sim(A,B) = 1/2
    assert.deepEqual(result[0].because, [AB]);   // потому что вам понравился AB
});
test("уже знакомые маршруты не рекомендуются", () => {
    const likes = new Map([["A", new Set([AB, C])], ["B", new Set([AB, C])]]);
    const result = collaborativeRecommendations({
        userId: "A", likesByUser: likes, interacted: new Set([AB, C]), candidates: new Set([D])
    });
    assert.deepEqual(result, []);
});
test("пользователи без общих маршрутов не влияют", () => {
    const likes = new Map([["A", new Set([AB])], ["Z", new Set([D])]]);
    const result = collaborativeRecommendations({
        userId: "A", likesByUser: likes, interacted: new Set([AB]), candidates: new Set([D])
    });
    assert.deepEqual(result, []);
});
test("баллы от нескольких похожих пользователей суммируются", () => {
    const likes = new Map([
        ["A", new Set([AB])],
        ["B", new Set([AB, C])],
        ["E", new Set([AB, C])]
    ]);
    const result = collaborativeRecommendations({
        userId: "A", likesByUser: likes, interacted: new Set([AB]), candidates: new Set([C])
    });
    assert.equal(result[0].score, 1);
});
test("более похожий пользователь весит больше", () => {
    const likes = new Map([
        ["A", new Set([1, 2, 3])],
        ["B", new Set([1, 2, 3, 10])],   // sim = 3/4
        ["E", new Set([1, 20, 21, 22])]  // sim = 1/6
    ]);
    const result = collaborativeRecommendations({
        userId: "A", likesByUser: likes, interacted: new Set([1, 2, 3]), candidates: new Set([10, 20])
    });
    assert.deepEqual(result.map((r) => r.routeId), [10, 20]);
    assert.ok(result[0].score > result[1].score);
});
test("у пользователя без «понравившихся» рекомендаций нет", () => {
    const likes = new Map([["A", new Set()], ["B", new Set([AB])]]);
    assert.deepEqual(collaborativeRecommendations({
        userId: "A", likesByUser: likes, interacted: new Set(), candidates: new Set([AB])
    }), []);
});

console.log("Популярность");
test("без оценок все получают одинаковую базу, различия — только по 2ГИС", () => {
    const scores = popularityScores([
        { id: 1, ratingAvg: null, ratingCount: 0, favorites: 0, gisWeight: 100 },
        { id: 2, ratingAvg: null, ratingCount: 0, favorites: 0, gisWeight: 10 }
    ]);
    assert.ok(scores.get(1) > scores.get(2));
});
test("одна пятёрка не обгоняет маршрут с 10 оценками 4.8", () => {
    const scores = popularityScores([
        { id: 1, ratingAvg: 5, ratingCount: 1, favorites: 0, gisWeight: 0 },
        { id: 2, ratingAvg: 4.8, ratingCount: 10, favorites: 3, gisWeight: 0 }
    ]);
    assert.ok(scores.get(2) > scores.get(1));
});
test("избранное повышает популярность", () => {
    const scores = popularityScores([
        { id: 1, ratingAvg: 4, ratingCount: 2, favorites: 0, gisWeight: 0 },
        { id: 2, ratingAvg: 4, ratingCount: 2, favorites: 5, gisWeight: 0 }
    ]);
    assert.ok(scores.get(2) > scores.get(1));
});
test("низкая средняя оценка снижает популярность", () => {
    const scores = popularityScores([
        { id: 1, ratingAvg: 2, ratingCount: 6, favorites: 0, gisWeight: 0 },
        { id: 2, ratingAvg: 5, ratingCount: 6, favorites: 0, gisWeight: 0 }
    ]);
    assert.ok(scores.get(2) > scores.get(1));
});
test("пустой список не ломает расчёт", () => {
    assert.equal(popularityScores([]).size, 0);
    assert.equal(DEFAULT_PRIOR, 4);
});

console.log(`\nПройдено тестов: ${passed}`);
