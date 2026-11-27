// Назначить модератора.
//
//   Уже зарегистрированный пользователь:
//     node scripts/make-moderator.js email@example.com
//   Создать нового модератора:
//     node scripts/make-moderator.js email@example.com имя пароль
//
// После назначения роли достаточно обновить страницу сайта.
const bcrypt = require("bcryptjs");
const db = require("../database/db");

const [emailArg, username, password] = process.argv.slice(2);

if (!emailArg) {
    console.log("Укажи email: node scripts/make-moderator.js email@example.com");
    process.exit(1);
}

const email = emailArg.trim().toLowerCase();
const user = db.prepare("SELECT id, username FROM users WHERE email = ?").get(email);

if (user) {
    db.prepare("UPDATE users SET role = 'moderator' WHERE id = ?").run(user.id);
    console.log(`Готово: ${user.username} (${email}) теперь модератор.`);
} else if (username && password) {
    if (username.length < 3 || username.length > 30 || password.length < 8) {
        console.log("Имя — от 3 до 30 символов, пароль — минимум 8.");
        process.exit(1);
    }

    db.prepare(`
        INSERT INTO users (username, email, password_hash, role)
        VALUES (?, ?, ?, 'moderator')
    `).run(username, email, bcrypt.hashSync(password, 10));

    console.log(`Готово: создан модератор ${username} (${email}).`);
} else {
    console.log("Пользователь с таким email не найден.");
    console.log("Создать нового: node scripts/make-moderator.js email имя пароль");
    process.exit(1);
}
