// Step 15: sending signed webhooks (Standard Webhooks) for the Events extension.
//
// A webhook is "the server POSTs to a URL the client gave us". Three things can go wrong, and this file
// handles each one:
//   1. The URL points somewhere it must not (our own network, a cloud metadata address): checkCallbackUrl.
//   2. The receiver cannot tell a real delivery from a fake one: every POST is signed with HMAC-SHA256
//      using the secret the client chose, so only we and the client can make a valid signature.
//   3. A stranger subscribes someone else's URL to flood it: the caller (events.ts) first sends a
//      "verification" POST and only starts delivering if the receiver echoes the nonce back.
//
// Python picture: hmac.new(secret, f"{id}.{ts}.{body}".encode(), hashlib.sha256) -> base64.

export type WebhookError = "connection_refused" | "timeout" | "tls_error" | "http_4xx" | "http_5xx" | "challenge_failed";

const SECRET_RE = /^whsec_[A-Za-z0-9+/]{32,86}={0,2}$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const LOCAL_SUFFIXES = [".local", ".localhost", ".internal", ".lan", ".home", ".corp", ".intranet"];
export const DELIVERY_TIMEOUT_MS = 5000;

// Returns a sentence to show the caller, or null when the URL is acceptable.
// We cannot look up a name's IP address from inside a Worker before connecting, so this check is
// deliberately strict about WHAT the URL looks like: https, port 443, a real public-looking name,
// no login in the URL, no numeric address. NOTES.md records that DNS-time IP validation is a known gap.
export function checkCallbackUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "The callback URL is not a valid URL.";
  }
  if (url.protocol !== "https:") return "The callback URL must start with https://.";
  if (url.username || url.password) return "The callback URL must not contain a user name or password.";
  if (url.port !== "" && url.port !== "443") return "The callback URL must use the normal https port (443).";
  const host = url.hostname.toLowerCase();
  if (host.length > 253 || !host.includes(".") || host.startsWith("[") || host.includes(":") || IPV4.test(host)) {
    return "The callback URL must use a public host name, not an IP address or a local name.";
  }
  if (host === "localhost" || LOCAL_SUFFIXES.some((s) => host.endsWith(s))) return "The callback URL must use a public host name, not an IP address or a local name.";
  if (raw.length > 500) return "The callback URL is too long (500 characters at most).";
  return null;
}

export const isValidSecret = (secret: string): boolean => SECRET_RE.test(secret);

function secretBytes(secret: string): Uint8Array {
  const bin = atob(secret.slice("whsec_".length));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

const toBase64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));

// "v1," + base64 HMAC-SHA256 over "<id>.<timestamp>.<body>", exactly as the Standard Webhooks spec says.
export async function signWebhook(secret: string, msgId: string, timestamp: number, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", secretBytes(secret) as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${msgId}.${timestamp}.${body}`));
  return `v1,${toBase64(mac)}`;
}

// Compares two strings without stopping at the first difference, so timing reveals nothing.
export function sameText(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export type PostResult = { ok: true; text: string } | { ok: false; error: WebhookError; retryable: boolean };

// One signed POST. No redirects are followed (a redirect could send us to an address we never checked),
// the wait is capped, and the answer's body is read only on success and never shown to anyone: a failure
// is reduced to a fixed category word, so this cannot be used to read what is behind a URL.
// The id stays the same on every retry of the same message; the timestamp and signature are made fresh.
export async function postWebhook(url: string, secret: string, subscriptionId: string, msgId: string, body: string): Promise<PostResult> {
  const timestamp = Math.floor(Date.now() / 1000);
  try {
    const res = await fetch(url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      headers: {
        "content-type": "application/json",
        "webhook-id": msgId,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": await signWebhook(secret, msgId, timestamp, body),
        "x-mcp-subscription-id": subscriptionId,
      },
      body,
    });
    if (res.status >= 200 && res.status < 300) return { ok: true, text: (await res.text()).slice(0, 2000) };
    if (res.status >= 500) return { ok: false, error: "http_5xx", retryable: true };
    // 408, 425 and 429 mean "not now"; every other 4xx (and any redirect) will not get better. 413 never retries.
    const retryable = res.status === 408 || res.status === 425 || res.status === 429;
    return { ok: false, error: "http_4xx", retryable };
  } catch (error) {
    const e = error as { name?: string; message?: string };
    if (e.name === "TimeoutError" || e.name === "AbortError") return { ok: false, error: "timeout", retryable: true };
    if (/tls|ssl|certificate|handshake/i.test(e.message ?? "")) return { ok: false, error: "tls_error", retryable: false };
    return { ok: false, error: "connection_refused", retryable: true };
  }
}
