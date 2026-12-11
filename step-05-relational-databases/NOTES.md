# Step 05 notes: relational databases, normal forms and Neon

**Live MCP URL:** https://learn-mcp-step-05.tj-yazman.workers.dev/mcp

## What I built
- The Step 04 server (Better Auth on D1, companies, roles) now has its **business data in Neon Postgres**. Sign-in data stays in D1.
- The KV notes tools and the `NOTES` binding are gone. Three new **read-only** tools sit on the sales data: `describe_schema`, `answer_business_question` and `compare_designs`. `list_company_members` stays.
- Six numbered migrations in `db/migrations/` take a messy spreadsheet through 1NF, 2NF and 3NF. A small runner (`npm run migrate`) applies them once each and records them in `public.schema_migrations`.
- `npm run seed:live -- <company id>` copies the demo company's data into my own company, so my signed-in account sees it.
- `npm run check:db` runs every migration and every query on a real Postgres (PGlite, in memory), with two companies, and fails on any cross-company leak.

## The walkthrough: from a spreadsheet to 3NF

### 0. The flat sheet (`0002_flat_sales.sql`, table `staging.flat_sales`)
One row per order line: order number, date, customer name, email and city, product name, category, unit price, quantity. 311 rows, Dec 2025 to Nov 2026. No keys, every column nullable. I put in deliberate mess.

Three anomalies, each run in `BEGIN ... ROLLBACK` (`db/anomaly-demos.sql`):
- **Update anomaly:** Ali Traders appears with two cities (Lahore and Islamabad) because the city is copied on every row.
- **Insert anomaly:** I cannot record a new product until someone buys it; it needs a fake order row.
- **Delete anomaly:** cancelling Okara Organics' only order erased the customer and the Gift Hamper product together (both counts went to 0).

### 1. First normal form (`0003_first_normal_form.sql`)
- **Rule:** one value per cell, no repeating groups, and a key for every row.
- **What broke it:** four rows had several products in one cell (`'Tea 500g, Sugar 1kg'`, with a summed price), and the table had no key.
- **Fix:** one row per product on an order, in `staging.sales_1nf` with the primary key `(order_no, product_name)`. The migration ends with a check that the revenue total and order count match the flat table, or it fails.

### 2. Second normal form (`0004_second_normal_form.sql`)
- **Rule:** in a table with a composite key, every other column depends on the whole key.
- **What broke it:** the key is `(order_no, product_name)`. `order_date` and the customer columns need only `order_no`; `category` needs only `product_name`.
- **Fix:** `orders_2nf` (key `order_no`), `products_2nf` (key `product_name`) and `order_lines_2nf` (the whole key, with `quantity` and `unit_price`). The `INSERT ... SELECT DISTINCT` into `orders_2nf` would fail on a primary-key clash if one order had two different dates or cities.

### 3. Third normal form (`0005_third_normal_form.sql`)
- **Rule:** no column depends on another non-key column.
- **What broke it:** `order_no -> customer_email -> customer_name, customer_city`. The name and city describe the customer, not the order. The category text is also a repeated copy.
- **Fix:** `customers` and `categories` become tables; `orders` and `products` point to them with ids. Final tables: `customers`, `categories`, `products`, `orders`, `order_items`.
- **The company in every key:** every row has an `org_id`, and `org_id` is the first column of every primary key and every foreign key, for example `FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)`. Postgres refuses a row that points at another company's row (checked in `check:db`).
- **Constraints:** `NOT NULL`, `CHECK (quantity > 0)`, `CHECK (unit_price >= 0)`, `UNIQUE (org_id, email)`, `UNIQUE (org_id, name)`, `UNIQUE (org_id, order_no)`.
- **A copy on purpose:** `order_items.unit_price` repeats the catalogue price, which breaks 3NF deliberately. The price charged must not change when `products.list_price` changes.
- `0006_load_demo_company.sql` loads the data as the company `demo`.

### ER diagram
```mermaid
erDiagram
  customers ||--o{ orders : places
  orders ||--|{ order_items : contains
  products ||--o{ order_items : "is sold as"
  categories ||--o{ products : groups

  customers {
    text org_id PK
    bigint customer_id PK
    text name
    text email "unique per company"
    text city
  }
  categories {
    text org_id PK
    bigint category_id PK
    text name "unique per company"
  }
  products {
    text org_id PK
    bigint product_id PK
    bigint category_id FK
    text name "unique per company"
    numeric list_price
  }
  orders {
    text org_id PK
    bigint order_id PK
    text order_no "unique per company"
    bigint customer_id FK
    date order_date
  }
  order_items {
    text org_id PK
    bigint order_id PK
    bigint product_id PK
    int quantity
    numeric unit_price "copy on purpose"
  }
```
Every arrow is a foreign key that includes `org_id`.

## The three tools
All three are `readOnlyHint: true`. None takes SQL, a company id or a user id from the model.

| Tool | What it does |
| --- | --- |
| `describe_schema` | The tables, columns, primary and foreign keys, and my company's row count per table |
| `answer_business_question` | Runs one of ten named questions. Optional `from`, `to` (dates) and `limit` (1 to 20) |
| `compare_designs` | Runs one question (`total_revenue`, `revenue_by_city`, `product_prices`) on the flat sheet and on my normalized tables and lists the differences |

The ten questions: `monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `revenue_by_city`, `average_order_value`, `inactive_customers`, `products_never_sold`, `price_vs_list`, `largest_orders`.

## Tenant isolation (the main risk)
- **The company comes from the verified token**, via `currentIdentity()`, and is passed to the database as parameter `$1`. It is never read from tool input. A test sends `org_id: "zed"` as input while signed in as Acme: `$1` is still `acme`.
- **Fixed SQL.** The model picks a name from an enum. Values (company, dates, limit) travel only as parameters, never inside the SQL text.
- **Every table is joined on `org_id`** (`JOIN public.order_items oi ON oi.org_id = o.org_id AND ...`), so another company's row cannot be reached even through a wrong foreign key.
- **One decision I made:** `staging.flat_sales` has no company column. It is a shared, made-up sample (the same for everyone, no real customer data). `compare_designs` runs only the flat side on it; the normalized side is always filtered by my company. The tool description says this.
- **Proof, in three layers:**
  1. `npm test` (51 tests): the SQL sent for each tool has the caller's company as `$1`; two companies get two different values; bad question names, bad dates and `from > to` are refused before the database is touched; a database error never shows a host or user name to the model.
  2. `test/questions.test.ts`: static checks on all ten SQL texts (only `$1..$4`, only `SELECT`, an `org_id` condition for every table).
  3. `npm run check:db`: real Postgres, two companies. All ten questions return none of the other company's rows, a company that does not exist gets no rows, and a foreign key to another company's row is refused.
- **Not done:** a live test with a second account (free Claude accounts cannot add custom connectors). Postgres row-level security comes in Step 06; for now reads are protected by the `org_id` filters and the tests above, and links by the composite foreign keys.

## Decisions and why
- **Neon HTTP driver (`@neondatabase/serverless`, `neon()`)**: a Worker cannot keep a TCP connection between requests; one fetch per query works. The tools are read-only, so no transactions are needed. The migration and seed scripts run in Node and use `Pool` with the `ws` package.
- **Ten fixed questions instead of free SQL**: the model can never run a query I did not write and review.
- **Ali Traders keeps Islamabad** in `customers`: its newest orders show that it moved from Lahore. Old order lines keep their history through the order date.
- **Basmati Rice 5kg catalogue price is 1950** (the higher, newer price). The lines keep what was actually charged (1850 or 1950), so `price_vs_list` still shows the difference.
- **Own D1 database for this step** (`learn-mcp-step-05-auth`), so Step 04's graded auth data cannot be touched.
- **Neon branches:** the `step-05` branch is the graded one (the Worker uses it); `dev` is for experiments and is still empty.

## Known limits
- The flat sheet is a sample; if I change my company's data later, `total_revenue` in `compare_designs` will stop matching, and the tool says why.
- Each query is one HTTPS call to Neon, so the first call after a quiet period can be slower.
- Carried over from Step 04: sign-up is open and emails are not verified; sign-in rate limiting is counted per Worker instance (a speed bump, not a wall); JWT claims stay until the token expires.
- Local scripts that talk to Neon need `--network-family-autoselection-attempt-timeout=5000` on my machine (Node gave up after 250 ms per address; `curl` worked). The deployed Worker is not affected.

## How to test
- `npm test`: 51 tests in the Workers runtime. `npm run typecheck`: clean. `npm run check:db`: real Postgres checks.
- `npm run migrate` applies the migrations to the branch in `.dev.vars`; `npm run migrate:live` and `npm run seed:live -- <company id>` use `.dev.vars.live` (git-ignored).
- Prompts to try in Claude and ChatGPT:
  1. "Use Stockroom Sales to explain how my sales database is designed: the tables, the keys, and how many rows my company has in each."
  2. "Who are my top 3 customers by revenue, what were my best 3 products, and what was my revenue in October and November 2026?"
  3. "Why did the old spreadsheet give one customer two different cities? Compare the flat spreadsheet with my normalized tables."

## Client behaviour
- **Claude:** connected to the new URL and used all three tools. The schema answer listed the five tables and my row counts (20 customers, 6 categories, 13 products, 125 orders, 315 order items). The business answers matched my own database check (top product Basmati Rice 5kg, 359,400; October 117,460; November 81,960). The comparison named Ali Traders' two cities and the four multi-product cells. Screenshot: `claude.png` (the comparison answer, with the tool call shown).
- **ChatGPT:** it explained the schema with my real row counts (20 customers, 6 categories, 13 products, 125 orders, 315 order items, 479 in total) and answered the "two cities" comparison the same way as Claude. Screenshots: `chatgpt.png` (schema) and `chatgpt-compare.png` (comparison).
