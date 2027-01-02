"""Step 07, Python study twin: the tenant context, tenant names and the envelope
(src/tenant.ts, src/tenant-names.ts, src/company-choice.ts), as plain Python.

NOT deployed or submitted (the TypeScript is the deliverable). The ideas:

  AsyncLocalStorage   -> contextvars.ContextVar (ONE frozen TenantContext per request)
  D1 member/tenant    -> two dicts, read on EVERY request, so demotion/removal is instant
  fail closed         -> a missing or odd tenant row means 403, never "assume shared"
  tenant_key(...)     -> every KV key / object name starts with org:<orgId>
  TenantEnvelope      -> {org_id, user_id, request_id} carried by every queue message / job
"""
from __future__ import annotations

import re
from contextvars import ContextVar
from dataclasses import dataclass

ORG_CLAIM = "https://stockroom/org"
_SAFE = re.compile(r"^[A-Za-z0-9_-]+$")


class Forbidden(Exception):
    """Turn this into an HTTP 403 in a real server."""


@dataclass(frozen=True)  # frozen = no handler can change who the caller is
class TenantContext:
    org_id: str
    user_id: str
    role: str                 # "admin" | "member"
    tier: str                 # "shared" | "dedicated"
    db_binding: str | None    # only for dedicated companies


_store: ContextVar[TenantContext] = ContextVar("tenant")


def run_as(ctx: TenantContext, fn):
    token = _store.set(ctx)
    try:
        return fn()
    finally:
        _store.reset(token)


def current_tenant() -> TenantContext:
    try:
        return _store.get()
    except LookupError:
        raise RuntimeError("No tenant context for this request.") from None


def _to_role(stored: str) -> str:
    roles = [r.strip() for r in stored.split(",")]
    return "admin" if "admin" in roles or "owner" in roles else "member"


def resolve_tenant(members: dict[tuple[str, str], str], tenants: dict[str, dict], claims: dict) -> TenantContext:
    """members: (user_id, org_id) -> role text. tenants: org_id -> {"tier", "db_binding"}."""
    user_id, org_id = claims.get("sub"), claims.get(ORG_CLAIM)
    if not isinstance(user_id, str) or not isinstance(org_id, str):
        raise Forbidden("the token has no company. Reconnect to sign in again.")
    stored = members.get((user_id, org_id))
    if stored is None:
        raise Forbidden("you are not a member of this company.")
    row = tenants.get(org_id)                 # no row = a normal company on the shared tables
    tier = row["tier"] if row else "shared"
    binding = row.get("db_binding") if row else None
    if tier not in ("shared", "dedicated") or (tier == "dedicated" and not binding):
        raise Forbidden("this company's setup is invalid. Contact support.")
    return TenantContext(org_id, user_id, _to_role(stored), tier, binding if tier == "dedicated" else None)


# ---- names (tenant-names.ts) ---------------------------------------------------------------
def _safe_org(org_id: str) -> str:
    if not _SAFE.match(org_id):       # ':' above all: "org:a"+"b:c" must never equal "org:a:b"+"c"
        raise ValueError("Invalid company id for a tenant name.")
    return org_id


def tenant_key(ctx: TenantContext, *parts: str) -> str:
    if not parts:
        raise ValueError("tenant_key needs at least one part.")
    for p in parts:
        if not p or ":" in p:
            raise ValueError("tenant_key parts must be non-empty and contain no ':'.")
    return ":".join(["org", _safe_org(ctx.org_id), *parts])


def tenant_object_name(ctx: TenantContext) -> str:
    return f"org:{_safe_org(ctx.org_id)}"


@dataclass(frozen=True)
class TenantEnvelope:
    org_id: str
    user_id: str
    request_id: str

    def __post_init__(self):
        if not _SAFE.match(self.org_id) or not self.user_id or not self.request_id:
            raise ValueError("Invalid tenant envelope.")


def make_envelope(ctx: TenantContext, request_id: str) -> TenantEnvelope:
    return TenantEnvelope(ctx.org_id, ctx.user_id, request_id)


# ---- which company goes into the token (company-choice.ts) --------------------------------
def must_choose_company(memberships: list[tuple[str, str]], user_id: str, is_continuation: bool) -> bool:
    """memberships: (user_id, org_id) rows. Ask only if the person belongs to more than one company."""
    if is_continuation:
        return False
    return sum(1 for u, _ in memberships if u == user_id) > 1


def company_for_token(memberships: list[tuple[str, str]], user_id: str, picked: str | None) -> str | None:
    """memberships are in created order. A pick counts only if they are a member RIGHT NOW."""
    mine = [o for u, o in memberships if u == user_id]
    if picked and picked in mine:
        return picked
    return mine[0] if mine else None
