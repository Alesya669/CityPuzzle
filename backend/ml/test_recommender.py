"""Проверки ML-модуля: python ml/test_recommender.py (без pytest)."""
import pandas as pd

import recommender as rc


def make(routes, users, ratings=(), favorites=(), interests=()):
    """routes: [(id, category, tags)], ratings: [(user, route, value)]."""
    rt = pd.DataFrame({
        "id": [r[0] for r in routes], "user_id": 0,
        "title": [f"R{r[0]}" for r in routes], "description": [f"{r[1]}" for r in routes],
        "category": [r[1] for r in routes], "tags": [r[2] for r in routes],
        "gis_weight": 0, "points_text": "",
    })
    return rc.Data(
        pd.DataFrame({"id": users, "username": [f"u{u}" for u in users]}),
        rc.build_documents(rt),
        pd.DataFrame(list(ratings), columns=["user_id", "route_id", "rating"]),
        pd.DataFrame(list(favorites), columns=["user_id", "route_id"]),
        pd.DataFrame(columns=["user_id", "route_id", "views"]),
        pd.DataFrame(list(interests), columns=["user_id", "interest"]),
    )


def test_tz_example():
    # A любит AB, B любит AB и C → A должен получить C
    data = make(
        [(1, "Парки", []), (2, "Храмы", []), (3, "Гастрономия", [])],
        [10, 20, 30],
        ratings=[(10, 1, 5), (10, 2, 5), (20, 1, 5), (20, 2, 5), (20, 3, 5), (30, 3, 5)],
    )
    model = rc.fit(data)
    recs = rc.recommend(model, 10, mode="cf")
    assert [r["route_id"] for r in recs] == [3], recs


def test_seen_routes_excluded():
    data = make([(1, "Парки", []), (2, "Храмы", [])], [10], ratings=[(10, 1, 5)], favorites=[(10, 2)])
    assert rc.recommend(rc.fit(data), 10) == []


def test_cold_start_uses_interests():
    data = make(
        [(1, "Парки", []), (2, "Храмы", []), (3, "Гастрономия", [])], [10],
        interests=[(10, "Храмы")],
    )
    recs = rc.recommend(rc.fit(data), 10)
    assert recs[0]["route_id"] == 2 and recs[0]["strategy"] == "cold_start"
    assert recs[0]["reason_kind"] == "interest"


def test_cold_start_without_data_falls_back_to_popularity():
    data = make([(1, "Парки", []), (2, "Храмы", [])], [10, 20], ratings=[(20, 2, 5)])
    recs = rc.recommend(rc.fit(data), 10)
    assert recs[0]["route_id"] == 2 and recs[0]["reason_kind"] == "popular"


def test_content_model_prefers_same_category():
    data = make(
        [(1, "Храмы", ["История"]), (2, "Храмы", ["История"]), (3, "Гастрономия", ["Кафе"])],
        [10], ratings=[(10, 1, 5), (10, 3, 2)],
    )
    # у пользователя один «лайк» (маршрут 1) — берём чистую контентную модель
    recs = rc.recommend(rc.fit(data), 10, mode="content")
    assert recs[0]["route_id"] == 2


def test_empty_tables():
    # в только что созданной базе нет ни оценок, ни избранного, ни просмотров
    data = make([(1, "Парки", []), (2, "Храмы", [])], [10, 20])
    data = rc.clean(data)
    recs = rc.recommend(rc.fit(data), 10)
    assert {r["route_id"] for r in recs} == {1, 2}


def test_metrics():
    p, r = rc.precision_recall_at_k([1, 2, 3, 4, 5], {2, 9}, 5)
    assert p == 0.2 and r == 0.5
    p, r = rc.precision_recall_at_k([1, 2, 3], {1, 2, 3}, 3)
    assert p == 1.0 and r == 1.0


def test_hybrid_beats_random_on_synthetic():
    report = rc.evaluate_ranking(rc.synthetic_data(), k=5, seeds=(0, 1, 2))
    m = report["models"]
    assert m["hybrid"]["precision_at_k"] > m["random"]["precision_at_k"] * 2


if __name__ == "__main__":
    tests = [(n, f) for n, f in sorted(globals().items()) if n.startswith("test_")]
    for name, fn in tests:
        fn()
        print("ok  ", name)
    print(f"Пройдено проверок: {len(tests)}")
