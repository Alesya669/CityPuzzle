const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// Фото маршрутов, загруженные пользователями, лежат в backend/uploads/routes
const UPLOAD_DIR = path.join(__dirname, "..", "uploads", "routes");
const URL_PREFIX = "/uploads/routes/";
const MAX_BYTES = 600 * 1024;

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const DATA_URL = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/;

// Тип определяем по первым байтам файла, а не по тому, что заявил браузер
function detectType(buffer) {
    if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
        return "jpeg";
    }

    if (buffer.length > 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
        return "png";
    }

    if (buffer.length > 12 && buffer.subarray(0, 4).toString("latin1") === "RIFF" &&
        buffer.subarray(8, 12).toString("latin1") === "WEBP") {
        return "webp";
    }

    return null;
}

const EXTENSIONS = { jpeg: "jpg", png: "png", webp: "webp" };

// Сохраняет картинку из data-URL и возвращает её адрес вида /uploads/routes/<имя>.jpg.
// При ошибке бросает Error с текстом для пользователя.
function saveRouteImage(dataUrl) {
    const match = typeof dataUrl === "string" ? DATA_URL.exec(dataUrl) : null;

    if (!match) {
        throw new Error("Фото должно быть картинкой JPEG, PNG или WebP");
    }

    const buffer = Buffer.from(match[2], "base64");

    if (buffer.length > MAX_BYTES) {
        throw new Error("Фото слишком большое (максимум около 600 КБ после сжатия)");
    }

    const type = detectType(buffer);

    if (!type || type !== match[1]) {
        throw new Error("Файл не похож на настоящую картинку");
    }

    const name = `${crypto.randomBytes(16).toString("hex")}.${EXTENSIONS[type]}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, name), buffer);

    return URL_PREFIX + name;
}

// Удаляет файл, только если это наше загруженное фото (стартовые фото не трогаем)
function deleteRouteImage(url) {
    if (typeof url !== "string" || !url.startsWith(URL_PREFIX)) return;

    const name = url.slice(URL_PREFIX.length);
    if (!/^[a-f0-9]{32}\.(jpg|png|webp)$/.test(name)) return;

    try {
        fs.unlinkSync(path.join(UPLOAD_DIR, name));
    } catch {
        // файла уже нет — ничего страшного
    }
}

module.exports = { saveRouteImage, deleteRouteImage, UPLOAD_DIR };
