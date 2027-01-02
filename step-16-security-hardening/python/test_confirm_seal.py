import pytest

from confirm_seal import args_hash, confirmed, mint, verify

KEY = b"k" * 40
ARGS = {"email": "old@example.com"}


def token(org="acme", user="ana", tool="remove_member", args=ARGS, now=1000.0):
    return mint(KEY, org, user, {"k": "k", "t": tool, "a": args_hash(args)}, now)


def test_the_right_user_with_the_right_word_confirms():
    assert confirmed(KEY, "acme", "ana", token(), "remove_member", ARGS, "old@example.com", "old@example.com", now=1100.0)


def test_a_wrong_or_missing_word_does_not():
    for typed in ("", "yes", "OLD@example.com "):
        assert not confirmed(KEY, "acme", "ana", token(), "remove_member", ARGS, typed, "old@example.com", now=1100.0)


def test_another_user_or_company_cannot_replay_it():
    for org, user in (("acme", "ana2"), ("zed", "ana")):
        with pytest.raises(ValueError, match="bind"):
            verify(KEY, org, user, token(), now=1100.0)


def test_expired_after_five_minutes():
    with pytest.raises(ValueError, match="expired"):
        verify(KEY, "acme", "ana", token(), now=1000.0 + 301)


def test_a_changed_token_or_another_key_is_refused():
    t = token()
    with pytest.raises(ValueError, match="mac"):
        verify(KEY, "acme", "ana", t[:-3] + "AAA", now=1100.0)
    with pytest.raises(ValueError, match="mac"):
        verify(b"x" * 40, "acme", "ana", t, now=1100.0)
    with pytest.raises(ValueError, match="malformed"):
        verify(KEY, "acme", "ana", "garbage", now=1100.0)


def test_it_is_for_one_request_only():
    other = {"email": "other@example.com"}
    assert not confirmed(KEY, "acme", "ana", token(), "remove_member", other, "other@example.com", "other@example.com", now=1100.0)
    assert not confirmed(KEY, "acme", "ana", token(), "clear_draft", ARGS, "old@example.com", "old@example.com", now=1100.0)


def test_a_short_key_is_refused():
    with pytest.raises(ValueError):
        mint(b"short", "acme", "ana", {}, 1000.0)
