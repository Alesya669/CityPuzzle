// Запуск из папки backend:  node scripts/add-tags.js
// Проставляет интересы уже существующим маршрутам (для будущих рекомендаций).
// Повторный запуск безопасен.
const db = require("../database/db");

const TAGS = {
    "Парк Краснодар": ["Парки", "Фонтаны", "Арт-объекты", "Панорамы", "Семейный отдых"],
    "Соборы центра Краснодара": ["Храмы", "Архитектура", "История"],
    "Парк «Солнечный остров»": ["Парки", "Семейный отдых"],
    "Гастротур «Малая Азия»": ["Гастрономия"]
};

const find = db.prepare("SELECT id FROM routes WHERE title = ?");
const insert = db.prepare("INSERT OR IGNORE INTO route_tags (route_id, tag) VALUES (?, ?)");

let added = 0;

db.transaction(() => {
    for (const [title, tags] of Object.entries(TAGS)) {
        const route = find.get(title);
        if (!route) continue;

        for (const tag of tags) {
            added += insert.run(route.id, tag).changes;
        }
    }
})();

console.log(`Добавлено интересов: ${added}`);
