// Демо-данные для показа рекомендаций.
//
//   node scripts/demo-recommendations.js            — создать демо-пользователей с оценками и избранным
//   node scripts/demo-recommendations.js --remove   — удалить их (вместе с оценками и избранным)
//
// Демо-пользователи называются demo_* и войти под ними нельзя.
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const db = require("../database/db");

if (process.argv.includes("--remove")) {
    const removed = db.prepare("DELETE FROM users WHERE username LIKE 'demo\\_%' ESCAPE '\\'").run();
    console.log(`Удалено демо-пользователей: ${removed.changes}`);
    process.exit(0);
}

// Кто какие маршруты (по названию) оценил или добавил в избранное.
// Сценарий: пользователь, которому нравятся «Парк Краснодар» и «Соборы», получит рекомендацию «Солнечный остров».
const SCENARIO = {
    demo_boris: { ratings: { "Парк Краснодар": 5, "Соборы центра Краснодара": 4 }, favorites: ["Парк «Солнечный остров»"] },
    demo_clara: { ratings: { "Парк Краснодар": 5, "Парк «Солнечный остров»": 5 }, favorites: [] },
    demo_denis: { ratings: { "Соборы центра Краснодара": 5, "Гастротур «Малая Азия»": 4 }, favorites: [] },
    demo_elena: { ratings: { "Парк «Солнечный остров»": 4, "Гастротур «Малая Азия»": 5 }, favorites: ["Парк Краснодар"] },
    demo_fedor: { ratings: { "Парк Краснодар": 2, "Гастротур «Малая Азия»": 3 }, favorites: [] }
};

const findRoute = db.prepare("SELECT id FROM routes WHERE title = ? AND status = 'approved'");
const findUser = db.prepare("SELECT id FROM users WHERE username = ?");
const insertUser = db.prepare(`
    INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)
`);
const rate = db.prepare(`
    INSERT INTO ratings (user_id, route_id, rating) VALUES (?, ?, ?)
    ON CONFLICT (user_id, route_id) DO UPDATE SET rating = excluded.rating
`);
const favorite = db.prepare("INSERT OR IGNORE INTO favorites (user_id, route_id) VALUES (?, ?)");

db.transaction(() => {
    for (const [username, data] of Object.entries(SCENARIO)) {
        let user = findUser.get(username);

        if (!user) {
            const hash = bcrypt.hashSync(crypto.randomBytes(24).toString("hex"), 10);
            insertUser.run(username, `${username}@demo.local`, hash);
            user = findUser.get(username);
        }

        for (const [title, value] of Object.entries(data.ratings)) {
            const route = findRoute.get(title);
            if (route) rate.run(user.id, route.id, value);
        }

        for (const title of data.favorites) {
            const route = findRoute.get(title);
            if (route) favorite.run(user.id, route.id);
        }
    }
})();

console.log("Демо-данные созданы. Удалить: node scripts/demo-recommendations.js --remove");
