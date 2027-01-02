import pytest

from tenant import (ORG_CLAIM, Forbidden, TenantContext, TenantEnvelope, company_for_token, current_tenant,
                    make_envelope, must_choose_company, resolve_tenant, run_as, tenant_key, tenant_object_name)

CLAIMS = {"sub": "u1", ORG_CLAIM: "orgA"}


def test_shared_is_the_default_and_role_comes_from_the_table():
    ctx = resolve_tenant({("u1", "orgA"): "member,admin"}, {}, CLAIMS)
    assert (ctx.tier, ctx.role, ctx.db_binding) == ("shared", "admin", None)


def test_demotion_and_removal_take_effect_next_call():
    members = {("u1", "orgA"): "admin"}
    assert resolve_tenant(members, {}, CLAIMS).role == "admin"
    members[("u1", "orgA")] = "member"
    assert resolve_tenant(members, {}, CLAIMS).role == "member"
    del members[("u1", "orgA")]
    with pytest.raises(Forbidden):
        resolve_tenant(members, {}, CLAIMS)


def test_a_token_for_a_company_you_do_not_belong_to_is_refused():
    with pytest.raises(Forbidden):
        resolve_tenant({("u1", "orgB"): "admin"}, {}, CLAIMS)


def test_fail_closed_on_bad_tenant_rows():
    m = {("u1", "orgA"): "member"}
    with pytest.raises(Forbidden):
        resolve_tenant(m, {"orgA": {"tier": "weird"}}, CLAIMS)
    with pytest.raises(Forbidden):
        resolve_tenant(m, {"orgA": {"tier": "dedicated", "db_binding": None}}, CLAIMS)
    ctx = resolve_tenant(m, {"orgA": {"tier": "dedicated", "db_binding": "HD_A"}}, CLAIMS)
    assert ctx.db_binding == "HD_A"


def test_no_company_in_token():
    with pytest.raises(Forbidden):
        resolve_tenant({}, {}, {"sub": "u1"})


def test_context_is_per_request_and_frozen():
    ctx = TenantContext("orgA", "u1", "member", "shared", None)
    assert run_as(ctx, lambda: current_tenant().org_id) == "orgA"
    with pytest.raises(RuntimeError):
        current_tenant()
    with pytest.raises(Exception):
        ctx.org_id = "orgB"  # type: ignore[misc]


def test_names_always_start_with_the_company_and_reject_colons():
    ctx = TenantContext("orgA", "u1", "member", "shared", None)
    assert tenant_key(ctx, "settings") == "org:orgA:settings"
    assert tenant_object_name(ctx) == "org:orgA"
    with pytest.raises(ValueError):
        tenant_key(ctx, "b:c")
    with pytest.raises(ValueError):
        tenant_key(TenantContext("a:b", "u", "member", "shared", None), "x")


def test_envelope_carries_company_user_request():
    ctx = TenantContext("orgA", "u1", "member", "shared", None)
    assert make_envelope(ctx, "r1") == TenantEnvelope("orgA", "u1", "r1")
    with pytest.raises(ValueError):
        TenantEnvelope("a:b", "u", "r")


def test_company_choice():
    rows = [("u1", "orgA"), ("u1", "orgB"), ("u2", "orgC")]
    assert must_choose_company(rows, "u1", False) is True
    assert must_choose_company(rows, "u1", True) is False
    assert must_choose_company(rows, "u2", False) is False
    assert company_for_token(rows, "u1", "orgB") == "orgB"
    assert company_for_token(rows, "u1", "orgC") == "orgA"   # stale/foreign pick falls back to oldest
    assert company_for_token(rows, "u9", "orgA") is None
