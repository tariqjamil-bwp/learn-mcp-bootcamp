# Step 04 notes: sign-in, companies and roles

**Live MCP URL:** https://learn-mcp-step-04.tj-yazman.workers.dev/mcp

## What I built
- **Sign-in with Better Auth on D1.** Users, sessions and OAuth data live in a D1 database (`learn-mcp-step-04-auth`).
- **Companies.** The organization plugin models a company. On a user's first session they get a personal company and are its admin.
- **Roles:** `member` and `admin` only. The creator of a company is `admin`.
- **JWT access tokens** for `/mcp`, with a company claim (`https://stockroom/org`) added when the token is issued, read from the member table.
- **The role is read from D1 on every request** (`src/identity.ts`), never from the token.
- **CIMD client registration** (Client ID Metadata Documents). The metadata fetch is a Workers-safe wrapper: https only, no IP addresses or localhost, no redirects, 5 second timeout, 64 KB limit.
- **KV keys** now look like `org:ORGID:user:USERID:note:<time>:<id>`. A note id with `:` or other odd characters is rejected, so one user's key space cannot be reached from another.
- **`list_company_members`**: admin only, lists the people in the caller's own company (id, name, email, role). Members get "Forbidden: admin role required."
- Small server-rendered `/sign-in` and `/consent` pages. Text from clients or users is shown with `textContent`, and a nonce-based Content-Security-Policy is sent.

## Decisions and why
- **Role not in the token:** a removal or demotion then applies on the very next call. A token claim would stay true until it expires.
- **Company id comes from the token claim, never from tool arguments:** the model or a user cannot ask for another company's data.
- **No company picker:** each user has exactly one personal company for now, so there is nothing to choose.
- **Personal company created in the session hook:** a "user created" hook ran after the first session had already been made, which left the sign-up session without an active company.

## Known limits
- **KV `list` can lag by about a minute**, so a new note may not show up in `list_notes` straight away. `get_note` and `delete_note` find notes through the same list, so they can lag too. It showed up on its own after a short wait. KV is meant for data that can be a minute stale, and notes move to Neon in step 5.
- **JWT claims stay as they were until the token expires** (about one hour). That is why the role is checked in D1 instead.
- **Sign-in rate limiting** is on but counted in memory per Worker instance, so it is a speed bump, not a hard wall. A Cloudflare rate-limit rule or database storage would be stronger.
- **Sign-up is open and emails are not verified.** Anyone can create an account, but each account only reaches its own personal company.
- **No live change notifications for notes**, so one company's write cannot reach another company's listeners. Tenant-scoped events come in step 15.
- SSO and Enterprise-Managed Authorization are not built (optional).

## How to test
- `npm test` runs 16 tests in the Workers runtime: the 4 notes tests, plus security tests (the CIMD fetch wall, the sign-in rate limit, forged tokens get 401, no tool takes a company or user id), user A cannot see or delete user B's notes (same and other company), bad note ids are rejected, only admins can list members and only for their own company, the role comes from the database each time, and non-members get a 403.
- Claude and ChatGPT: connect to the `/mcp` URL above, then create a note, list notes and list the company members.

## Client behaviour
- **Claude:** connected through the full flow (discovery, sign-in, consent, token) and works. Screenshot: `claude.png`.
- **ChatGPT:** it connected and listed the Acme note. Screenshot: `chatgpt.png`.

## Tenant isolation proof
The live second-account check was not done in a client (free Claude accounts cannot add custom connectors). Tenant isolation is proven by the automated tests and by the live Claude and ChatGPT runs for the first account. The tests are: one user's notes are invisible to a same-company user and to another company's user, members are listed only for the admin's own company, and a non-member gets a 403.

## Defence recording
https://drive.google.com/file/d/1T46uYtg0wKroeiHGwi2vFJtYLKOQ2CL4/view?usp=drive_link
