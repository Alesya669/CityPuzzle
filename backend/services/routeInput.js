const { INTERESTS } = require("./interests");

const MAX_POINTS = 20;
const MAX_TAGS = 5;
// Только https-ссылки на 2ГИС (в том числе короткие go.2gis.com)
const GIS_HOST = /(^|\.)2gis\.(ru|com|kz|kg|uz|by|az|ae|cl|cz|it|cy|ua)$/i;

function normalizeGisUrl(value) {
    if (typeof value !== "string") return null;

    const text = value.trim();
    if (text.length === 0 || text.length > 500) return null;

    let url;
    try {
        url = new URL(text);
    } catch {
        return null;
    }

    if (url.protocol !== "https:" || !GIS_HOST.test(url.hostname)) return null;

    return url.toString();
}

// Проверка данных формы маршрута. Возвращает { error } или { value }.
function validateRouteInput(body) {
    const input = body || {};

    const title = typeof input.title === "string" ? input.title.trim() : "";
    if (title.length < 3 || title.length > 80) {
        return { error: "Название маршрута — от 3 до 80 символов" };
    }

    const description = typeof input.description === "string" ? input.description.trim() : "";
    if (description.length < 10 || description.length > 1000) {
        return { error: "Описание — от 10 до 1000 символов" };
    }

    if (!INTERESTS.includes(input.category)) {
        return { error: "Выбери категорию из списка" };
    }

    let tags = [];
    if (input.tags !== undefined) {
        if (!Array.isArray(input.tags) || input.tags.some((tag) => !INTERESTS.includes(tag))) {
            return { error: "Интересы нужно выбирать из списка" };
        }

        tags = [...new Set(input.tags)].filter((tag) => tag !== input.category);

        if (tags.length > MAX_TAGS) {
            return { error: `Можно выбрать не больше ${MAX_TAGS} интересов` };
        }
    }

    let duration = null;
    if (input.duration !== undefined && input.duration !== null && input.duration !== "") {
        duration = Number(input.duration);

        if (!Number.isInteger(duration) || duration < 5 || duration > 1440) {
            return { error: "Длительность — целое число минут от 5 до 1440" };
        }
    }

    if (!Array.isArray(input.points) || input.points.length < 2) {
        return { error: "Добавь хотя бы две точки маршрута" };
    }

    if (input.points.length > MAX_POINTS) {
        return { error: `В маршруте не больше ${MAX_POINTS} точек` };
    }

    const points = [];

    for (let index = 0; index < input.points.length; index++) {
        const point = input.points[index] || {};
        const number = index + 1;
        const pointTitle = typeof point.title === "string" ? point.title.trim() : "";

        if (pointTitle.length < 2 || pointTitle.length > 100) {
            return { error: `Точка ${number}: название — от 2 до 100 символов` };
        }

        const gisUrl = normalizeGisUrl(point.gisUrl);
        if (!gisUrl) {
            return { error: `Точка ${number}: нужна ссылка на 2ГИС (https://2gis.ru/...)` };
        }

        points.push({ title: pointTitle, gisUrl });
    }

    return {
        value: { title, description, category: input.category, tags, duration, points }
    };
}

module.exports = { validateRouteInput, MAX_POINTS, MAX_TAGS };
