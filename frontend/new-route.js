const content = document.getElementById("form-content");
const editId = new URLSearchParams(location.search).get("edit");

const MAX_POINTS = 20;
const MAX_TAGS = 5;

let interests = [];
// Состояние формы: список точек хранится здесь, а не только в полях ввода
let points = [{ title: "", gisUrl: "" }, { title: "", gisUrl: "" }];

function showMessage(text) {
    content.replaceChildren(el("p", "page-message", text));
}

function showLoginPrompt() {
    const box = el("div", "page-message");
    box.append("Чтобы предложить маршрут, ");

    const link = el("a", "inline-link", "войди в аккаунт");
    link.href = "index.html?auth=login&next=new-route.html";
    box.append(link, ".");

    content.replaceChildren(box);
}

// Сжимаем фото в браузере: не шире 1200 px, JPEG — так оно весит около 100–250 КБ
function resizeToJpeg(file, maxSide = 1200, quality = 0.82) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const image = new Image();

        image.onload = () => {
            const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
            const canvas = document.createElement("canvas");
            canvas.width = Math.round(image.width * scale);
            canvas.height = Math.round(image.height * scale);
            canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
            URL.revokeObjectURL(url);
            resolve(canvas.toDataURL("image/jpeg", quality));
        };

        image.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error("Не удалось прочитать картинку"));
        };

        image.src = url;
    });
}

function field(labelText, input, hint) {
    const wrapper = el("div", "form-field");
    const label = el("label", null, labelText);

    if (input.id) label.htmlFor = input.id;

    wrapper.append(label, input);
    if (hint) wrapper.append(el("p", "field-hint", hint));

    return wrapper;
}

function buildForm(initial) {
    const form = el("form", "route-form");
    form.noValidate = true;

    form.append(el("h1", null, editId ? "Редактирование маршрута" : "Предложить маршрут"));
    form.append(el("p", "form-intro", editId
        ? "После сохранения маршрут снова уйдёт на проверку модератору."
        : "Расскажи о своей прогулке по Краснодару. После проверки модератором маршрут появится в общем списке."));

    // --- название и описание ---
    const titleInput = el("input");
    titleInput.id = "route-title";
    titleInput.type = "text";
    titleInput.maxLength = 80;
    titleInput.placeholder = "Например: Вечер на набережной";
    titleInput.value = initial.title || "";

    const descriptionInput = el("textarea");
    descriptionInput.id = "route-description";
    descriptionInput.rows = 5;
    descriptionInput.maxLength = 1000;
    descriptionInput.placeholder = "Чем интересен маршрут, для кого он, что посмотреть по пути";
    descriptionInput.value = initial.description || "";

    // --- категория ---
    const categorySelect = el("select");
    categorySelect.id = "route-category";
    categorySelect.append(new Option("Выбери категорию", ""));
    for (const interest of interests) categorySelect.append(new Option(interest, interest));
    categorySelect.value = initial.category || "";

    // --- интересы ---
    const tagsBox = el("div", "tag-list");
    const selectedTags = new Set(initial.tags || []);

    for (const interest of interests) {
        const chip = el("label", "tag-chip");
        const checkbox = el("input");
        checkbox.type = "checkbox";
        checkbox.value = interest;
        checkbox.checked = selectedTags.has(interest);

        checkbox.addEventListener("change", () => {
            if (checkbox.checked && tagsBox.querySelectorAll("input:checked").length > MAX_TAGS) {
                checkbox.checked = false;
                message.textContent = `Можно выбрать не больше ${MAX_TAGS} интересов.`;
                message.className = "form-message error";
            }
        });

        chip.append(checkbox, el("span", null, interest));
        tagsBox.append(chip);
    }

    // --- фото ---
    // undefined — не менять, null — убрать, строка — новое фото (data-URL)
    let newImage;
    const preview = el("div", "image-preview");
    const imageInput = el("input");
    imageInput.type = "file";
    imageInput.id = "route-image";
    imageInput.accept = "image/jpeg,image/png,image/webp";
    imageInput.className = "visually-hidden";

    const chooseImage = el("label", "auth-button", "Выбрать фото");
    chooseImage.htmlFor = "route-image";
    const removeImage = el("button", "auth-button", "Убрать фото");
    removeImage.type = "button";

    function paintImage() {
        const shown = newImage === undefined ? initial.image : newImage;
        removeImage.hidden = !shown;
        preview.replaceChildren();

        if (shown) {
            const img = el("img");
            img.src = shown;
            img.alt = "Фото маршрута";
            preview.append(img);
        } else {
            preview.append(el("span", null, "Фото не выбрано"));
        }
    }

    imageInput.addEventListener("change", async () => {
        const file = imageInput.files[0];
        if (!file) return;

        if (file.size > 15 * 1024 * 1024) {
            message.textContent = "Файл слишком большой (максимум 15 МБ).";
            message.className = "form-message error";
            return;
        }

        try {
            newImage = await resizeToJpeg(file);
            message.textContent = "";
            message.className = "form-message";
            paintImage();
        } catch (error) {
            message.textContent = error.message;
            message.className = "form-message error";
        }
    });

    removeImage.addEventListener("click", () => {
        newImage = null;
        imageInput.value = "";
        paintImage();
    });

    const imageField = el("div", "form-field");
    const imageButtons = el("div", "avatar-buttons");
    imageButtons.append(chooseImage, imageInput, removeImage);
    imageField.append(
        el("label", null, "Фото для карточки маршрута (необязательно)"),
        preview,
        imageButtons,
        el("p", "field-hint", "Лучше всего подходит горизонтальное фото. Перед публикацией его увидит модератор.")
    );

    // --- длительность ---
    const durationInput = el("input");
    durationInput.id = "route-duration";
    durationInput.type = "number";
    durationInput.min = 5;
    durationInput.max = 1440;
    durationInput.placeholder = "Например: 90";
    durationInput.value = initial.duration && !initial.autoDuration ? initial.duration : "";

    // --- точки ---
    const pointsBox = el("div", "points-editor");

    function paintPoints() {
        pointsBox.replaceChildren(...points.map((point, index) => {
            const row = el("div", "point-row");
            row.append(el("span", "point-index", String(index + 1)));

            const nameInput = el("input");
            nameInput.type = "text";
            nameInput.maxLength = 100;
            nameInput.placeholder = "Название места";
            nameInput.setAttribute("aria-label", `Название точки ${index + 1}`);
            nameInput.value = point.title;
            nameInput.addEventListener("input", () => { point.title = nameInput.value; });

            const linkInput = el("input");
            linkInput.type = "url";
            linkInput.placeholder = "Ссылка на место в 2ГИС: https://2gis.ru/...";
            linkInput.setAttribute("aria-label", `Ссылка 2ГИС для точки ${index + 1}`);
            linkInput.value = point.gisUrl;
            linkInput.addEventListener("input", () => { point.gisUrl = linkInput.value; });

            const fields = el("div", "point-fields");
            fields.append(nameInput, linkInput);

            const tools = el("div", "point-tools");

            for (const [symbol, label, action, disabled] of [
                ["↑", "Поднять выше", () => move(index, -1), index === 0],
                ["↓", "Опустить ниже", () => move(index, 1), index === points.length - 1],
                ["✕", "Удалить точку", () => remove(index), points.length <= 2]
            ]) {
                const button = el("button", "point-tool", symbol);
                button.type = "button";
                button.title = label;
                button.setAttribute("aria-label", label);
                button.disabled = disabled;
                button.addEventListener("click", action);
                tools.append(button);
            }

            row.append(fields, tools);
            return row;
        }));

        addPoint.disabled = points.length >= MAX_POINTS;
    }

    function move(index, shift) {
        const target = index + shift;
        [points[index], points[target]] = [points[target], points[index]];
        paintPoints();
    }

    function remove(index) {
        points.splice(index, 1);
        paintPoints();
    }

    const addPoint = el("button", "auth-button add-point", "+ Добавить точку");
    addPoint.type = "button";
    addPoint.addEventListener("click", () => {
        points.push({ title: "", gisUrl: "" });
        paintPoints();
        pointsBox.querySelector(".point-row:last-child input").focus();
    });

    const message = el("p", "form-message");
    message.setAttribute("role", "status");

    const submit = el("button", "primary-button",
        editId ? "Сохранить и отправить на проверку" : "Отправить на модерацию");
    submit.type = "submit";

    const pointsField = el("div", "form-field");
    pointsField.append(
        el("label", null, "Точки маршрута (в порядке прохождения)"),
        pointsBox,
        addPoint,
        el("p", "field-hint", "Минимум две точки. Ссылку на место возьми в 2ГИС: открой карточку места и скопируй адрес из строки браузера.")
    );

    const tagsField = el("div", "form-field");
    tagsField.append(
        el("label", null, `Интересы (до ${MAX_TAGS}, необязательно)`),
        tagsBox,
        el("p", "field-hint", "Помогают рекомендовать маршрут тем, кому такое интересно.")
    );

    form.append(
        field("Название маршрута", titleInput),
        field("Описание", descriptionInput),
        field("Основная категория", categorySelect),
        tagsField,
        imageField,
        field("Примерная длительность, минут (необязательно)", durationInput,
            "Если не указать, посчитаем по 20 минут на точку."),
        pointsField,
        submit,
        message
    );

    paintPoints();
    paintImage();

    form.addEventListener("submit", async (event) => {
        event.preventDefault();

        const body = {
            title: titleInput.value,
            description: descriptionInput.value,
            category: categorySelect.value,
            tags: [...tagsBox.querySelectorAll("input:checked")].map((box) => box.value),
            points: points.map((point) => ({ title: point.title, gisUrl: point.gisUrl }))
        };

        if (durationInput.value.trim() !== "") body.duration = Number(durationInput.value);
        if (newImage !== undefined) body.image = newImage;

        submit.disabled = true;
        message.textContent = "Отправляем...";
        message.className = "form-message";

        try {
            const result = await apiRequest(editId ? `/routes/${editId}` : "/routes", {
                method: editId ? "PUT" : "POST",
                body
            });

            if (!result.ok) {
                throw new Error(result.data.error || "Не удалось отправить маршрут");
            }

            showSuccess();
        } catch (error) {
            message.textContent = networkErrorMessage(error);
            message.className = "form-message error";
            submit.disabled = false;
        }
    });

    return form;
}

function showSuccess() {
    const box = el("section", "success-box");
    box.append(
        el("h1", null, "Маршрут отправлен на модерацию"),
        el("p", null, "Мы проверим его и сообщим решение. Статус можно смотреть в личном кабинете, в разделе «Мои маршруты». До одобрения маршрут не виден другим пользователям.")
    );

    const actions = el("div", "success-actions");
    const profileLink = el("a", "primary-button", "Перейти в личный кабинет");
    profileLink.href = "profile.html";
    const another = el("a", "auth-button", "Предложить ещё один");
    another.href = "new-route.html";
    actions.append(profileLink, another);

    box.append(actions);
    content.replaceChildren(box);
}

async function init() {
    renderPageHeader();

    if (!getUser()) {
        showLoginPrompt();
        return;
    }

    if (getUser().role === "moderator") {
        showMessage("Модератор не предлагает маршруты: его задача — проверять маршруты пользователей.");
        return;
    }

    try {
        const list = await apiRequest("/routes/interests");
        if (!list.ok) throw new Error(list.data.error || "Не удалось загрузить список категорий");
        interests = list.data.interests;

        let initial = {};

        if (editId) {
            const result = await apiRequest(`/profile/routes/${encodeURIComponent(editId)}`);

            if (!result.ok) throw new Error(result.data.error || "Маршрут не найден");

            const route = result.data.route;

            if (route.status === "approved") {
                showMessage("Одобренный маршрут уже опубликован, изменить его нельзя.");
                return;
            }

            initial = route;
            points = route.points.map((p) => ({ title: p.title, gisUrl: p.gisUrl || "" }));
            while (points.length < 2) points.push({ title: "", gisUrl: "" });
        }

        content.replaceChildren(buildForm(initial));
    } catch (error) {
        showMessage(networkErrorMessage(error));
    }
}

document.addEventListener("auth-changed", init);
init();
