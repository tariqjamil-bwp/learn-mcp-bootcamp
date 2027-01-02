"""Step 16 Python twin: sealed confirmations (src/confirm.ts).

The TypeScript server seals a small JSON payload with HMAC-SHA256 and sends it to the client as `requestState`
(or as `confirmationToken`). It comes back as attacker-controlled input, so the server must check it:
  - the signature (was it made with OUR key, unchanged?)
  - the expiry (5 minutes)
  - the binding (the same company AND the same user as when it was made)
  - the payload (the same tool and the same arguments as the first call)
Same wire shape as the SDK:  "v1." + b64url(json) + "." + b64url(mac)
Run:  python3 -m pytest -q
"""
import base64
import hashlib
import hmac
import json
import time

TTL_SECONDS = 300
MIN_KEY_BYTES = 32


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _bind_tag(key: bytes, org_id: str, user_id: str) -> str:
    # The raw ids never travel to the client: only a keyed tag of them does.
    return _b64(hmac.new(key, f"bind:{org_id}\0{user_id}".encode(), hashlib.sha256).digest()[:16])


def args_hash(args: dict) -> str:
    """Same arguments => same hash (sorted keys, the two confirmation fields left out)."""
    clean = {k: v for k, v in sorted(args.items()) if k not in ("confirmationToken", "confirmationText")}
    return hashlib.sha256(json.dumps(clean, separators=(",", ":")).encode()).hexdigest()


def mint(key: bytes, org_id: str, user_id: str, payload: dict, now: float | None = None) -> str:
    if len(key) < MIN_KEY_BYTES:
        raise ValueError("the key must be at least 32 bytes")
    body = {"p": payload, "exp": int((now if now is not None else time.time()) + TTL_SECONDS), "b": _bind_tag(key, org_id, user_id)}
    part = _b64(json.dumps(body, separators=(",", ":")).encode())
    mac = hmac.new(key, f"v1.{part}".encode(), hashlib.sha256).digest()
    return f"v1.{part}.{_b64(mac)}"


def verify(key: bytes, org_id: str, user_id: str, token: str, now: float | None = None) -> dict:
    """Returns the payload, or raises ValueError with a fixed reason (never the payload)."""
    try:
        version, part, mac = token.split(".")
        if version != "v1":
            raise ValueError
        body = json.loads(_unb64(part))
        given = _unb64(mac)
    except Exception:
        raise ValueError("malformed") from None
    expected = hmac.new(key, f"v1.{part}".encode(), hashlib.sha256).digest()
    if not hmac.compare_digest(expected, given):  # constant time: timing reveals nothing
        raise ValueError("mac")
    if (now if now is not None else time.time()) > body["exp"]:
        raise ValueError("expired")
    if not hmac.compare_digest(_bind_tag(key, org_id, user_id).encode(), str(body.get("b")).encode()):
        raise ValueError("bind")
    return body["p"]


def confirmed(key: bytes, org_id: str, user_id: str, token: str, tool: str, args: dict, typed: str, phrase: str, now: float | None = None) -> bool:
    """The whole second call of the two-call fallback."""
    try:
        payload = verify(key, org_id, user_id, token, now)
    except ValueError:
        return False
    return payload == {"k": "k", "t": tool, "a": args_hash(args)} and typed.strip() == phrase
