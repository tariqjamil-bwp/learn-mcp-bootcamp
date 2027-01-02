import pytest

from search import (DIMENSIONS, StoredPassage, check_vectors, cosine_similarity, search_passages, split_rules,
                    test_embed_text as embed, title_to_slug)

POLICY = """# Discounts
1. Orders over 100000 get 5 percent off.
2. Discounts above 10 percent need manager approval.
"""


def test_embedding_is_repeatable_and_unit_length():
    a, b = embed("returns within 30 days"), embed("returns within 30 days")
    assert a == b and len(a) == DIMENSIONS
    assert cosine_similarity(a, a) == pytest.approx(1.0)


def test_shared_words_are_closer_than_unrelated_words():
    q = embed("how many days for returns")
    assert cosine_similarity(q, embed("returns are accepted within 30 days")) > cosine_similarity(q, embed("bulk discount approval"))


def test_embedding_matches_the_typescript_hash_for_one_word():
    # FNV-1a("a") = 0xE40C292C, slot = that % 1024 = 300 (same arithmetic as embed-core.ts)
    v = embed("a")
    assert v[0xE40C292C % DIMENSIONS] == pytest.approx(1.0)


def test_check_vectors_fails_loudly():
    with pytest.raises(ValueError):
        check_vectors(["a"], None)
    with pytest.raises(ValueError):
        check_vectors(["a", "b"], [[0.0] * DIMENSIONS])
    with pytest.raises(ValueError):
        check_vectors(["a"], [[0.0] * 5])
    with pytest.raises(ValueError):
        check_vectors(["a"], [[float("nan")] * DIMENSIONS])


def test_split_rules():
    title, passages = split_rules(POLICY)
    assert title == "Discounts" and [p.line for p in passages] == [1, 2]
    with pytest.raises(ValueError):
        split_rules("# T\n1. a\n3. b")
    with pytest.raises(ValueError):
        split_rules("# T\nno number here")
    with pytest.raises(ValueError):
        split_rules("# T\n")
    with pytest.raises(ValueError):
        split_rules("# T\n1. " + "x" * 6, max_rule_chars=5)


def test_slug():
    assert title_to_slug("Returns Policy!") == "returns-policy"
    assert title_to_slug("Crédit Terms") == "credit-terms"
    assert title_to_slug("!!!") == ""


def _store():
    def p(org, doc, line, text):
        return StoredPassage(org, doc, doc, line, text, embed(text))
    return [p("A", "returns", 1, "Returns are accepted within 30 days of delivery."),
            p("A", "discounts", 1, "Orders over 100000 get 5 percent off."),
            p("B", "secret", 1, "Returns are accepted within 90 days. Company B only.")]


def test_finds_the_matching_rule_with_a_citation():
    r = search_passages(_store(), "A", embed("returns accepted within 30 days"), threshold=0.3)
    assert not r["abstained"] and r["passages"][0]["document"] == "returns" and r["passages"][0]["line"] == 1


def test_abstains_when_nothing_is_close_enough():
    r = search_passages(_store(), "A", embed("zebra helicopter volcano"), threshold=0.3)
    assert r == {"abstained": True, "passages": []}


def test_never_returns_another_companys_passage():
    r = search_passages(_store(), "A", embed("returns accepted within 90 days company only"), threshold=0.0)
    assert all(p["document"] != "secret" for p in r["passages"])
    assert search_passages(_store(), "C", embed("returns"), threshold=0.0)["abstained"]
