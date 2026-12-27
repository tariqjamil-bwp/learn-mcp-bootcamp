// Password hashing with the Workers' native Web Crypto (PBKDF2), used by Better Auth.
// Why not Better Auth's default? Its scrypt runs as pure JavaScript on Workers and used so
// much CPU that sign-in failed with Cloudflare error 1102 (Worker exceeded resource limits).
// crypto.subtle runs natively, so the same work costs almost no Worker CPU.
//
// Stored format: "pbkdf2$<iterations>$<salt base64>$<hash base64>"

// 100,000 is the most iterations Workers allow for PBKDF2.
const ITERATIONS = 100_000;
const SALT_BYTES = 16;
const KEY_BYTES = 32;

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  // NFKC so the same visible password always gives the same bytes (as Better Auth does).
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFKC")), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, KEY_BYTES * 8);
  return new Uint8Array(bits);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const hash = await derive(password, salt, ITERATIONS);
  return `pbkdf2$${ITERATIONS}$${toBase64(salt)}$${toBase64(hash)}`;
}

export async function verifyPassword({ hash, password }: { hash: string; password: string }): Promise<boolean> {
  try {
    const [scheme, iterText, saltText, hashText] = hash.split("$");
    const iterations = Number(iterText);
    // Reject anything malformed. The iteration cap stops a tampered row from burning CPU.
    if (scheme !== "pbkdf2" || !Number.isInteger(iterations) || iterations < 1 || iterations > ITERATIONS) return false;
    if (!saltText || !hashText) return false;
    const expected = fromBase64(hashText);
    const actual = await derive(password, fromBase64(saltText), iterations);
    if (expected.length !== actual.length) return false;
    // Compare every byte, with no early return, so timing does not reveal where it differs.
    let diff = 0;
    for (let i = 0; i < actual.length; i++) diff |= actual[i]! ^ expected[i]!;
    return diff === 0;
  } catch {
    return false;
  }
}
