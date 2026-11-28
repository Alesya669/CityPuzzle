"""
Блок 6.3. ML-рекомендации CityPuzzle: гибридная модель на pandas / numpy / scikit-learn.

Запуск (из папки backend):
    python ml/recommender.py                       обучить модель и записать рекомендации в БД
    python ml/recommender.py --dry-run             то же, но без записи в БД (только вывод)
    python ml/recommender.py --evaluate            метрики качества на данных из БД
    python ml/recommender.py --evaluate --synthetic  метрики на синтетических данных
                                                   (в реальной БД пока слишком мало оценок)

Как это работает (подробнее — в README.md):
    score(u, r) = 0.5·CF + 0.3·Content + 0.2·Popularity
      CF         — item-based коллаборативная фильтрация, cosine_similarity по матрице «пользователь × маршрут»
      Content    — TF-IDF по описанию, категории и тегам + профиль пользователя (понравившиеся маршруты
                   и выбранные интересы), cosine_similarity
      Popularity — байесовская средняя оценка + вовлечённость (как в блоке 6.1)
    Холодный старт (мало данных у пользователя): интересы + популярность.
"""
from __future__ import annotations

import argparse
import json
import math
import sqlite3
import sys
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.decomposition import TruncatedSVD
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics import mean_squared_error
from sklearn.metrics.pairwise import cosine_similarity
from sklearn.model_selection import train_test_split

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR.parent / "database" / "cityroutes.sqlite"
METRICS_PATH = BASE_DIR / "metrics.json"

# ---------- параметры модели ----------
WEIGHTS = {"cf": 0.5, "content": 0.3, "pop": 0.2}   # веса гибрида
COLD_START_MIN_LIKES = 2                            # меньше «лайков» — холодный старт
COLD_WEIGHTS = {"interest": 0.6, "pop": 0.4}        # холодный старт: интересы + популярность
TOP_N = 10                                          # сколько рекомендаций хранить на пользователя
PRIOR_WEIGHT = 3                                    # вес общей средней в байесовской оценке
DEFAULT_PRIOR = 4.0
POP_WEIGHTS = {"rating": 0.6, "engagement": 0.35, "gis": 0.05}
MODEL_VERSION = "hybrid-v1"
SVD_ITERATIONS = 1
SVD_COMPONENTS = 3


# =====================================================================
# 1. Загрузка данных
# =====================================================================
@dataclass
class Data:
    users: pd.DataFrame          # id, username
    routes: pd.DataFrame         # id, user_id (автор), text, category, tags(list), gis_weight, doc
    ratings: pd.DataFrame        # user_id, route_id, rating
    favorites: pd.DataFrame      # user_id, route_id
    views: pd.DataFrame          # user_id, route_id, views
    interests: pd.DataFrame      # user_id, interest


def load_from_db(path: Path = DB_PATH) -> Data:
    if not path.exists():
        sys.exit(f"База не найдена: {path}. Сначала запусти сервер или scripts/seed.js")

    con = sqlite3.connect(path, timeout=30)
    try:
        q = lambda sql: pd.read_sql_query(sql, con)

        users = q("""
            SELECT id, username FROM users
             WHERE role = 'user' AND banned_at IS NULL AND username <> 'CityRoutes'
        """)

        routes = q("""
            SELECT r.id, r.user_id, r.title, r.description, COALESCE(r.category, '') AS category,
                   COALESCE((SELECT SUM(p.ratings_count_2gis) FROM route_points p
                              WHERE p.route_id = r.id), 0) AS gis_weight,
                   COALESCE((SELECT GROUP_CONCAT(p.title, ' ') FROM route_points p
                              WHERE p.route_id = r.id), '') AS points_text,
                   COALESCE((SELECT GROUP_CONCAT(t.tag, '|') FROM route_tags t
                              WHERE t.route_id = r.id), '') AS tags
              FROM routes r WHERE r.status = 'approved' ORDER BY r.id
        """)
        routes["tags"] = routes["tags"].map(lambda s: [t for t in s.split("|") if t])

        ratings = q("SELECT user_id, route_id, rating FROM ratings")
        favorites = q("SELECT user_id, route_id FROM favorites")
        views = q("SELECT user_id, route_id, views FROM route_views")
        interests = q("SELECT user_id, interest FROM user_interests")
    finally:
        con.close()

    return clean(Data(users, build_documents(routes), ratings, favorites, views, interests))


def build_documents(routes: pd.DataFrame) -> pd.DataFrame:
    """Текст маршрута для TF-IDF: категория и теги повторяются, чтобы весить больше описания."""
    routes = routes.copy()

    def doc(row) -> str:
        tags = " ".join(row["tags"])
        extra = row.get("points_text", "") or ""
        return " ".join([
            (row["category"] + " ") * 3, (tags + " ") * 2,
            row["title"], row["description"], extra,
        ]).lower()

    routes["doc"] = routes.apply(doc, axis=1)
    return routes


def clean(d: Data) -> Data:
    """Оставляем только известных пользователей и одобренные маршруты."""
    uid, rid = set(d.users["id"]), set(d.routes["id"])
    keep = lambda df: df[df["user_id"].isin(uid) & df["route_id"].isin(rid)].reset_index(drop=True) \
        if "route_id" in df.columns else df[df["user_id"].isin(uid)].reset_index(drop=True)
    # автор не «взаимодействует» со своим маршрутом
    author = dict(zip(d.routes["id"], d.routes["user_id"]))
    drop_own = lambda df: df.loc[np.array([author.get(r) != u for u, r in zip(df["user_id"], df["route_id"])], dtype=bool)]
    return Data(d.users, d.routes,
                drop_own(keep(d.ratings)).reset_index(drop=True),
                drop_own(keep(d.favorites)).reset_index(drop=True),
                drop_own(keep(d.views)).reset_index(drop=True),
                d.interests[d.interests["user_id"].isin(uid)].reset_index(drop=True))


# =====================================================================
# 2. Признаки: матрица «пользователь × маршрут»
# =====================================================================
def interaction_matrix(d: Data):
    """
    Сила интереса (0..1), собранная из трёх сигналов:
        0.50 · оценка   (3★→0.33, 4★→0.67, 5★→1; 1–2★ → 0)
        0.35 · избранное
        0.15 · просмотры (log, 5 просмотров = максимум)
    Возвращает (R, user_ids, route_ids), R — numpy-матрица.
    """
    uids = list(d.users["id"])
    rids = list(d.routes["id"])
    u_index = {u: i for i, u in enumerate(uids)}
    r_index = {r: i for i, r in enumerate(rids)}
    R = np.zeros((len(uids), len(rids)))

    for u, r, x in d.ratings[["user_id", "route_id", "rating"]].itertuples(index=False):
        R[u_index[u], r_index[r]] += 0.50 * max(x - 2, 0) / 3
    for u, r in d.favorites[["user_id", "route_id"]].itertuples(index=False):
        R[u_index[u], r_index[r]] += 0.35
    for u, r, v in d.views[["user_id", "route_id", "views"]].itertuples(index=False):
        R[u_index[u], r_index[r]] += 0.15 * min(math.log1p(v) / math.log1p(5), 1.0)

    return R, uids, rids


def liked_pairs(d: Data) -> pd.DataFrame:
    """«Понравилось» = в избранном или оценка ≥ 4 (то же определение, что в блоке 6.2)."""
    a = d.favorites[["user_id", "route_id"]]
    b = d.ratings.loc[d.ratings["rating"] >= 4, ["user_id", "route_id"]]
    return pd.concat([a, b]).drop_duplicates().reset_index(drop=True)


def seen_pairs(d: Data) -> set[tuple[int, int]]:
    """Маршруты, которые рекомендовать уже не нужно: оценены или сохранены."""
    pairs = set(map(tuple, d.ratings[["user_id", "route_id"]].values))
    pairs |= set(map(tuple, d.favorites[["user_id", "route_id"]].values))
    return {(int(u), int(r)) for u, r in pairs}


# =====================================================================
# 3. Три модели
# =====================================================================
def popularity_scores(d: Data, rids: list[int]) -> np.ndarray:
    """Популярность 0..1 (как в блоке 6.1): байесовская оценка + вовлечённость + вес 2ГИС."""
    stats = d.ratings.groupby("route_id")["rating"].agg(["mean", "count"])
    fav = d.favorites.groupby("route_id").size()
    total = stats["count"].sum()
    prior = float((stats["mean"] * stats["count"]).sum() / total) if total > 0 else DEFAULT_PRIOR
    gis = d.routes.set_index("id")["gis_weight"]

    n = np.array([stats["count"].get(r, 0) for r in rids], dtype=float)
    mean = np.array([stats["mean"].get(r, prior) for r in rids], dtype=float)
    f = np.array([fav.get(r, 0) for r in rids], dtype=float)
    g = np.array([gis.get(r, 0) for r in rids], dtype=float)

    bayes = (n * mean + PRIOR_WEIGHT * prior) / (n + PRIOR_WEIGHT)
    eng = (n + f) / (n + f).max() if (n + f).max() > 0 else np.zeros_like(n)
    gis_w = g / g.max() if g.max() > 0 else np.zeros_like(g)

    return (POP_WEIGHTS["rating"] * bayes / 5
            + POP_WEIGHTS["engagement"] * eng
            + POP_WEIGHTS["gis"] * gis_w)


def item_cf_scores(R: np.ndarray):
    """
    Item-based CF: сходство маршрутов = cosine_similarity их столбцов (кто их любит).
    Оценка маршрута j для пользователя u = Σ_i R[u,i] · sim(i,j).
    Пример из ТЗ: A любит AB, B любит AB и C → у маршрута C появляется сходство с AB → C попадает к A.
    Возвращает (scores [users×items], sim [items×items]).
    """
    if R.shape[1] == 0 or not R.any():
        return np.zeros_like(R), np.zeros((R.shape[1], R.shape[1]))
    sim = cosine_similarity(R.T)
    np.fill_diagonal(sim, 0.0)
    return R @ sim, sim


class ContentModel:
    """TF-IDF по тексту маршрута; профиль пользователя — взвешенное среднее понравившихся маршрутов."""

    def __init__(self, d: Data, rids: list[int]):
        docs = d.routes.set_index("id").loc[rids, "doc"].tolist()
        self.vectorizer = TfidfVectorizer(sublinear_tf=True, token_pattern=r"(?u)\b\w\w+\b")
        self.X = self.vectorizer.fit_transform(docs)                 # маршруты × слова
        self.item_sim = cosine_similarity(self.X)
        np.fill_diagonal(self.item_sim, 0.0)

    def interest_vector(self, interests: list[str]):
        return self.vectorizer.transform([(" ".join(interests) + " ") * 3]) if interests else None

    def scores(self, R: np.ndarray, interests_by_row: list[list[str]]) -> np.ndarray:
        """Профиль по вкусам (R) и по явным интересам; оценка — косинус профиля с маршрутами."""
        out = np.zeros_like(R)
        for row in range(R.shape[0]):
            weights = R[row]
            profile = None
            if weights.sum() > 0:
                profile = np.asarray(self.X.T @ weights).reshape(1, -1) / weights.sum()
            vec = self.interest_vector(interests_by_row[row])
            if vec is not None:
                vec = vec.toarray()
                profile = vec if profile is None else 0.7 * profile + 0.3 * vec
            if profile is not None and profile.any():
                out[row] = cosine_similarity(profile, self.X).ravel()
        return out

    def interest_scores(self, interests: list[str]) -> np.ndarray:
        vec = self.interest_vector(interests)
        return cosine_similarity(vec, self.X).ravel() if vec is not None else np.zeros(self.X.shape[0])


def minmax(x: np.ndarray) -> np.ndarray:
    """Приводим оценки разных моделей к шкале 0..1 внутри списка кандидатов."""
    if x.size == 0:
        return x
    lo, hi = x.min(), x.max()
    return (x - lo) / (hi - lo) if hi > lo else np.zeros_like(x)


# =====================================================================
# 4. Гибрид и холодный старт
# =====================================================================
@dataclass
class Model:
    rids: list[int]
    uids: list[int]
    R: np.ndarray
    cf: np.ndarray
    cf_sim: np.ndarray
    content: np.ndarray
    content_model: ContentModel
    pop: np.ndarray
    likes: dict[int, set[int]]
    seen: set[tuple[int, int]]
    interests: dict[int, list[str]]


def fit(d: Data) -> Model:
    R, uids, rids = interaction_matrix(d)
    interests = d.interests.groupby("user_id")["interest"].apply(list).to_dict()
    cf, sim = item_cf_scores(R)
    content_model = ContentModel(d, rids)
    content = content_model.scores(R, [interests.get(u, []) for u in uids])
    likes = liked_pairs(d).groupby("user_id")["route_id"].apply(set).to_dict()

    return Model(rids, uids, R, cf, sim, content, content_model,
                 popularity_scores(d, rids), likes, seen_pairs(d), interests)


def recommend(m: Model, user_id: int, top_n: int = TOP_N,
              weights: dict = WEIGHTS, mode: str = "hybrid") -> list[dict]:
    """
    mode: hybrid | cf | content | pop — отдельные модели нужны для оценки качества.
    Возвращает [{route_id, score, strategy, reason_kind, reason_route_id}].
    """
    row = m.uids.index(user_id)
    cand = [j for j, r in enumerate(m.rids) if (user_id, r) not in m.seen]
    if not cand:
        return []

    n_likes = len(m.likes.get(user_id, ()))
    interests = m.interests.get(user_id, [])
    cold = mode == "hybrid" and n_likes < COLD_START_MIN_LIKES

    pop = minmax(m.pop[cand])

    if cold:
        # Холодный старт: выбранные интересы + популярность
        interest = minmax(m.content_model.interest_scores(interests)[cand]) if interests else np.zeros(len(cand))
        score = COLD_WEIGHTS["interest"] * interest + COLD_WEIGHTS["pop"] * pop
        kinds = ["interest" if interest[k] > 0 else "popular" for k in range(len(cand))]
        reasons = [None] * len(cand)
        strategy = "cold_start"
    else:
        cf = minmax(m.cf[row, cand])
        content = minmax(m.content[row, cand])
        if mode == "cf":
            score = cf
        elif mode == "content":
            score = content
        elif mode == "pop":
            score = pop
        else:
            score = weights["cf"] * cf + weights["content"] * content + weights["pop"] * pop

        kinds, reasons = [], []
        for k, j in enumerate(cand):
            parts = {"similar": weights["cf"] * cf[k], "content": weights["content"] * content[k],
                     "popular": weights["pop"] * pop[k]}
            kind = max(parts, key=parts.get)
            reason = None
            liked = [m.rids.index(r) for r in m.likes.get(user_id, ()) if r in m.rids]
            if kind == "similar" and liked:
                reason = m.rids[max(liked, key=lambda i: m.cf_sim[i, j] * m.R[row, i])]
            elif kind == "content" and liked:
                reason = m.rids[max(liked, key=lambda i: m.content_model.item_sim[i, j])]
            kinds.append(kind)
            reasons.append(reason)
        strategy = "hybrid" if mode == "hybrid" else mode

    order = sorted(range(len(cand)), key=lambda k: (-score[k], m.rids[cand[k]]))[:top_n]
    return [{
        "route_id": int(m.rids[cand[k]]), "score": round(float(score[k]), 4),
        "strategy": strategy, "reason_kind": kinds[k],
        "reason_route_id": int(reasons[k]) if reasons[k] is not None else None,
    } for k in order]


# =====================================================================
# 5. Оценка качества
# =====================================================================
def precision_recall_at_k(recommended: list[int], relevant: set[int], k: int) -> tuple[float, float]:
    top = recommended[:k]
    hits = len(set(top) & relevant)
    return hits / k, (hits / len(relevant) if relevant else 0.0)


def split_data(d: Data, seed: int, test_size: float = 0.2):
    """train_test_split по понравившимся парам; контрольные пары полностью убираются из обучения."""
    likes = liked_pairs(d)
    # пользователь должен остаться хотя бы с COLD_START_MIN_LIKES лайками в обучении
    counts = likes.groupby("user_id")["route_id"].transform("size")
    eligible = likes[counts >= COLD_START_MIN_LIKES + 1]
    if len(eligible) < 5:
        return None
    train_likes, test_likes = train_test_split(eligible, test_size=test_size, random_state=seed)
    held = set(map(tuple, test_likes[["user_id", "route_id"]].values))
    drop = lambda df: df.loc[np.array([(u, r) not in held for u, r in zip(df["user_id"], df["route_id"])],
                                      dtype=bool)].reset_index(drop=True)
    train = Data(d.users, d.routes, drop(d.ratings), drop(d.favorites), drop(d.views), d.interests)
    relevant = test_likes.groupby("user_id")["route_id"].apply(set).to_dict()
    return train, relevant


def evaluate_ranking(d: Data, k: int = 5, seeds=(0, 1, 2, 3, 4), weights: dict = WEIGHTS) -> dict:
    names = ["pop", "cf", "content", "hybrid"]
    acc = {n: {"precision": [], "recall": []} for n in names}
    acc["random"] = {"precision": [], "recall": []}
    users_evaluated = 0

    for seed in seeds:
        split = split_data(d, seed)
        if split is None:
            return {}
        train, relevant = split
        model = fit(train)
        rng = np.random.default_rng(seed)
        users_evaluated = len(relevant)

        for name in names:
            ps, rs = [], []
            for u, rel in relevant.items():
                if u not in model.uids:
                    continue
                recs = [x["route_id"] for x in recommend(model, u, top_n=k, weights=weights, mode=name)]
                p, r = precision_recall_at_k(recs, rel, k)
                ps.append(p), rs.append(r)
            acc[name]["precision"].append(np.mean(ps)), acc[name]["recall"].append(np.mean(rs))

        ps, rs = [], []
        for u, rel in relevant.items():
            cand = [r for r in model.rids if (u, r) not in model.seen]
            recs = list(rng.permutation(cand))[:k]
            p, r = precision_recall_at_k(recs, rel, k)
            ps.append(p), rs.append(r)
        acc["random"]["precision"].append(np.mean(ps)), acc["random"]["recall"].append(np.mean(rs))

    return {
        "k": k, "splits": len(seeds), "users_in_test": users_evaluated,
        "models": {n: {"precision_at_k": round(float(np.mean(v["precision"])), 4),
                       "recall_at_k": round(float(np.mean(v["recall"])), 4)} for n, v in acc.items()},
    }


def predict_ratings_svd(train: pd.DataFrame, pairs: pd.DataFrame, k: int | None = None):
    k = k or SVD_COMPONENTS
    """Прогноз оценок: baseline (μ + b_u + b_i) + TruncatedSVD по остаткам."""
    mu = train["rating"].mean()
    reg = 5.0
    b_i = (train.groupby("route_id")["rating"].sum() - mu * train.groupby("route_id").size()) \
        / (train.groupby("route_id").size() + reg)
    tmp = train.assign(res=train["rating"] - mu - train["route_id"].map(b_i).fillna(0))
    b_u = tmp.groupby("user_id")["res"].sum() / (tmp.groupby("user_id").size() + reg)

    base = lambda df: (mu + df["user_id"].map(b_u).fillna(0) + df["route_id"].map(b_i).fillna(0)).values
    resid = train["rating"] - base(train)

    users = sorted(train["user_id"].unique())
    items = sorted(train["route_id"].unique())
    ui, ii = {u: i for i, u in enumerate(users)}, {r: i for i, r in enumerate(items)}
    M = np.zeros((len(users), len(items)))
    observed = np.zeros(M.shape, dtype=bool)
    for u, r, x in zip(train["user_id"], train["route_id"], resid):
        M[ui[u], ii[r]] = x
        observed[ui[u], ii[r]] = True

    # SVD по остаткам; при SVD_ITERATIONS > 1 пропуски заполняются прогнозом
    # предыдущей итерации (на разреженных данных это приводит к переобучению, поэтому 1)
    n_comp = max(1, min(k, min(M.shape) - 1))
    low = np.zeros_like(M)
    if min(M.shape) > 1:
        filled = M.copy()
        for _ in range(SVD_ITERATIONS):
            svd = TruncatedSVD(n_components=n_comp, random_state=0)
            low = svd.inverse_transform(svd.fit_transform(filled))
            filled = np.where(observed, M, low)

    latent = np.array([low[ui[u], ii[r]] if u in ui and r in ii else 0.0
                       for u, r in zip(pairs["user_id"], pairs["route_id"])])
    return (mu * np.ones(len(pairs)),
            base(pairs),
            np.clip(base(pairs) + latent, 1, 5))


def evaluate_rmse(d: Data, seeds=(0, 1, 2, 3, 4)) -> dict:
    if len(d.ratings) < 10:
        return {}
    out = {"global_mean": [], "baseline": [], "baseline_svd": []}
    for seed in seeds:
        train, test = train_test_split(d.ratings, test_size=0.2, random_state=seed)
        for name, pred in zip(out, predict_ratings_svd(train, test)):
            out[name].append(math.sqrt(mean_squared_error(test["rating"], pred)))
    return {name: round(float(np.mean(v)), 4) for name, v in out.items()}


def evaluate(d: Data, k: int = 5) -> dict:
    report = {
        "data": {"users": len(d.users), "routes": len(d.routes), "ratings": len(d.ratings),
                 "favorites": len(d.favorites), "views": len(d.views)},
        "ranking": evaluate_ranking(d, k),
        "rmse": evaluate_rmse(d),
    }

    # перебор весов гибрида (на тех же разбиениях) — для обоснования выбранных весов
    grid = []
    for cf in (0.3, 0.5, 0.7):
        for content in (0.1, 0.3, 0.5):
            pop = round(1 - cf - content, 2)
            if pop < 0:
                continue
            w = {"cf": cf, "content": content, "pop": pop}
            r = evaluate_ranking(d, k, weights=w)
            if r:
                grid.append({"weights": w, **r["models"]["hybrid"]})
    report["weight_search"] = sorted(grid, key=lambda x: -x["precision_at_k"])
    return report


def print_report(report: dict) -> None:
    print("\n=== Данные ===")
    print(", ".join(f"{k}: {v}" for k, v in report["data"].items()))
    r = report["ranking"]
    if not r:
        print("\nДанных пока мало для оценки (нужны пользователи минимум с 3 «лайками»). Используй --synthetic.")
    else:
        print(f"\n=== Precision@{r['k']} / Recall@{r['k']} "
              f"(среднее по {r['splits']} разбиениям train/test 80/20, пользователей в тесте: {r['users_in_test']}) ===")
        print(f"{'модель':<12}{'Precision@K':>14}{'Recall@K':>12}")
        titles = {"random": "случайная", "pop": "популярность", "cf": "item-CF",
                  "content": "контентная", "hybrid": "ГИБРИД"}
        for name in ("random", "pop", "cf", "content", "hybrid"):
            m = r["models"][name]
            print(f"{titles[name]:<12}{m['precision_at_k']:>14.3f}{m['recall_at_k']:>12.3f}")
    if report["rmse"]:
        print("\n=== RMSE прогноза оценок (80/20) ===")
        titles = {"global_mean": "средняя оценка", "baseline": "baseline μ+b_u+b_i",
                  "baseline_svd": "baseline + SVD"}
        for name, value in report["rmse"].items():
            print(f"{titles[name]:<22}{value:>8.3f}")
    if report["weight_search"]:
        print("\n=== Перебор весов гибрида (по Precision@K) ===")
        for row in report["weight_search"][:5]:
            w = row["weights"]
            print(f"CF {w['cf']:.1f} / контент {w['content']:.1f} / популярность {w['pop']:.1f}"
                  f"  →  P@K {row['precision_at_k']:.3f}, R@K {row['recall_at_k']:.3f}")


# =====================================================================
# 6. Синтетические данные (для оценки качества, пока в БД мало пользователей)
# =====================================================================
CATEGORIES = ["Арт-объекты", "Архитектура", "Парки", "Храмы", "История",
              "Гастрономия", "Набережные", "Панорамы", "Фонтаны", "Семейный отдых"]


def synthetic_data(n_users: int = 250, n_routes: int = 60, seed: int = 7) -> Data:
    """
    Пользователи делятся на «вкусы» (по 2 любимые категории). Им нравятся маршруты своих категорий,
    остальные они оценивают ниже или не видят. Популярность маршрутов специально неравномерна.
    """
    rng = np.random.default_rng(seed)
    cats = [CATEGORIES[i % len(CATEGORIES)] for i in range(n_routes)]
    second = [CATEGORIES[(i * 3 + 1) % len(CATEGORIES)] for i in range(n_routes)]
    routes = pd.DataFrame({
        "id": range(1, n_routes + 1), "user_id": 0,
        "title": [f"Маршрут {i} {cats[i - 1].lower()}" for i in range(1, n_routes + 1)],
        "description": [f"Прогулка: {cats[i - 1].lower()} и {second[i - 1].lower()} в центре города"
                        for i in range(1, n_routes + 1)],
        "category": cats, "tags": [[second[i]] for i in range(n_routes)],
        "gis_weight": rng.integers(0, 3000, n_routes), "points_text": "",
    })
    popularity = rng.dirichlet(np.ones(n_routes) * 0.6)

    users = pd.DataFrame({"id": range(1, n_users + 1), "username": [f"u{i}" for i in range(1, n_users + 1)]})
    ratings, favorites, views, interests = [], [], [], []
    for u in users["id"]:
        taste = set(rng.choice(CATEGORIES, 2, replace=False))
        if rng.random() < 0.7:
            interests += [(u, c) for c in taste]
        n_seen = int(rng.integers(5, 16))
        seen = rng.choice(n_routes, n_seen, replace=False, p=0.5 * popularity + 0.5 / n_routes)
        for j in seen:
            r = j + 1
            match = (cats[j] in taste) + 0.5 * (second[j] in taste)
            views.append((u, r, int(rng.integers(1, 4))))
            if rng.random() < 0.8:
                mean = 2.6 + 1.7 * min(match, 1.2)
                ratings.append((u, r, int(np.clip(round(rng.normal(mean, 0.7)), 1, 5))))
            if match >= 1 and rng.random() < 0.3:
                favorites.append((u, r))
    return Data(users, build_documents(routes),
                pd.DataFrame(ratings, columns=["user_id", "route_id", "rating"]),
                pd.DataFrame(favorites, columns=["user_id", "route_id"]),
                pd.DataFrame(views, columns=["user_id", "route_id", "views"]),
                pd.DataFrame(interests, columns=["user_id", "interest"]))


# =====================================================================
# 7. Запись результата в БД
# =====================================================================
def write_recommendations(d: Data, model: Model, db_path: Path = DB_PATH) -> int:
    rows = []
    for u in model.uids:
        for rank, rec in enumerate(recommend(model, u), start=1):
            rows.append((u, rec["route_id"], rank, rec["score"], rec["strategy"],
                         rec["reason_route_id"], rec["reason_kind"]))

    con = sqlite3.connect(db_path, timeout=30)
    try:
        with con:
            con.execute("""
                CREATE TABLE IF NOT EXISTS ml_recommendations (
                    user_id INTEGER NOT NULL, route_id INTEGER NOT NULL, rank INTEGER NOT NULL,
                    score REAL NOT NULL, strategy TEXT NOT NULL, reason_route_id INTEGER,
                    reason_kind TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY (user_id, route_id))
            """)
            con.execute("DELETE FROM ml_recommendations")
            con.executemany("""
                INSERT INTO ml_recommendations
                    (user_id, route_id, rank, score, strategy, reason_route_id, reason_kind)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            """, rows)
    finally:
        con.close()
    return len(rows)


def main() -> None:
    parser = argparse.ArgumentParser(description="ML-рекомендации CityPuzzle")
    parser.add_argument("--db", type=Path, default=DB_PATH, help="путь к SQLite-базе")
    parser.add_argument("--evaluate", action="store_true", help="посчитать метрики качества")
    parser.add_argument("--synthetic", action="store_true", help="для --evaluate: синтетические данные")
    parser.add_argument("--dry-run", action="store_true", help="не писать результат в БД")
    parser.add_argument("-k", type=int, default=5, help="K для Precision@K и Recall@K")
    args = parser.parse_args()

    if args.evaluate:
        data = synthetic_data() if args.synthetic else load_from_db(args.db)
        report = evaluate(data, args.k)
        report["source"] = "synthetic" if args.synthetic else "database"
        print_report(report)
        METRICS_PATH.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\nМетрики сохранены: {METRICS_PATH}")
        return

    data = load_from_db(args.db)
    if data.routes.empty or data.users.empty:
        print("Нет одобренных маршрутов или пользователей — рекомендовать нечего.")
        return

    model = fit(data)
    cold = sum(1 for u in model.uids if len(model.likes.get(u, ())) < COLD_START_MIN_LIKES)
    print(f"Пользователей: {len(model.uids)} (холодный старт: {cold}), маршрутов: {len(model.rids)}")

    if args.dry_run:
        titles = data.routes.set_index("id")["title"]
        for u in model.uids[:10]:
            name = data.users.set_index("id").loc[u, "username"]
            recs = recommend(model, u, top_n=3)
            print(f"  {name}: " + "; ".join(f"{titles[r['route_id']]} ({r['reason_kind']}, {r['score']})" for r in recs))
        return

    count = write_recommendations(data, model, args.db)
    print(f"Записано рекомендаций: {count} (версия модели {MODEL_VERSION})")


if __name__ == "__main__":
    main()
