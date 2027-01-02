import pytest

from notes_identity import (ORG_CLAIM, FakeKV, InvalidIdError, Scope, create_note, current_identity,
                            delete_note, get_note, Identity, list_notes, lookup_role, resolve_identity, run_as)

A = Scope("orgA", "alice")
B = Scope("orgB", "bob")


def test_other_company_cannot_list_or_read_my_notes():
    kv = FakeKV()
    n = create_note(kv, A, "Karachi Foods", "secret")
    assert list_notes(kv, B, 10)["total"] == 0
    assert get_note(kv, B, n.id) is None
    assert get_note(kv, A, n.id).text == "secret"


def test_same_company_other_user_is_also_separate():
    kv = FakeKV()
    n = create_note(kv, A, "X", "mine")
    assert get_note(kv, Scope("orgA", "carol"), n.id) is None


def test_ids_with_separators_are_refused():
    kv = FakeKV()
    with pytest.raises(InvalidIdError):
        list_notes(kv, Scope("orgA:user:bob", "x"), 10)
    with pytest.raises(InvalidIdError):
        get_note(kv, A, "*")


def test_delete_only_in_own_scope():
    kv = FakeKV()
    n = create_note(kv, A, "X", "t")
    with pytest.raises(Exception):
        delete_note(kv, B, n.id)
    delete_note(kv, A, n.id)


def test_role_comes_from_members_not_token():
    members = {("alice", "orgA"): "member,admin"}
    claims = {"sub": "alice", ORG_CLAIM: "orgA", "role": "admin"}
    ident, code = resolve_identity(members, claims)
    assert code == 200 and ident.role == "admin"
    members[("alice", "orgA")] = "member"  # demoted: next request sees it at once
    assert resolve_identity(members, claims)[0].role == "member"
    del members[("alice", "orgA")]         # removed
    assert resolve_identity(members, claims) == (None, 403)


def test_missing_company_claim_is_403_and_owner_is_admin():
    assert resolve_identity({}, {"sub": "a"}) == (None, 403)
    assert lookup_role({("u", "o"): "owner"}, "u", "o") == "admin"


def test_identity_is_per_request():
    with pytest.raises(RuntimeError):
        current_identity()
    assert run_as(Identity("u", "o", "member"), lambda: current_identity().org_id) == "o"
