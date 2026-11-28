const cors = require("cors");
const express = require("express");
const path = require("path");
const db = require("./database/db");

const app = express();
app.use(cors());

const PORT = 3000;

// Лимит больше стандартного: аватар и фото маршрута приходят картинкой в base64
app.use(express.json({ limit: "1mb" }));

const authRoutes = require("./routes/auth");
app.use("/api/auth", authRoutes);
console.log("Маршруты авторизации подключены");

const routeCatalog = require("./routes/routes");
app.use("/api/routes", routeCatalog);
console.log("Маршруты каталога подключены");

const profileRoutes = require("./routes/profile");
app.use("/api/profile", profileRoutes);
console.log("Маршруты профиля подключены");

const recommendationRoutes = require("./routes/recs");
app.use("/api/recommendations", recommendationRoutes);
console.log("Маршруты рекомендаций подключены");

const reviewRoutes = require("./routes/reviews");
app.use("/api/reviews", reviewRoutes);
console.log("Маршруты отзывов подключены");

const moderationRoutes = require("./routes/moderation");
app.use("/api/moderation", moderationRoutes);
console.log("Маршруты модерации подключены");

app.post("/api/test", (req, res) => {
    res.json({ message: "POST работает" });
});

app.get("/api/health", (req, res) => {
    res.json({
        status: "ok",
        message: "CityPuzzle backend работает!"
    });
});

// Сайт открывается по адресу http://localhost:3000 — так вход сохраняется
// между страницами, а запросы идут на тот же адрес, что и сам сайт.
// Фото маршрутов, загруженные пользователями
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

app.use(express.static(path.join(__dirname, "..", "frontend")));

app.listen(PORT, () => {
    console.log(`CityPuzzle backend: http://localhost:${PORT}`);
    require("./services/mlRunner").start();
});
