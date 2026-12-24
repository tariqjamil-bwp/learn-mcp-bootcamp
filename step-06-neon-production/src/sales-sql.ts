// The fixed SQL behind describe_schema and compare_designs. Kept apart from sales.ts
// (which talks to the database) so tests can run this SQL against a real Postgres.
// Same rule as questions.ts: fixed text, values only through $1, and every business table
// is tied to the caller's company with org_id.

export const COLUMNS_SQL = `
  SELECT c.table_name AS "table", c.column_name AS "column", c.data_type AS type,
         (c.is_nullable = 'YES') AS nullable
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.table_name = ANY (ARRAY['customers','categories','products','orders','order_items'])
  ORDER BY c.table_name, c.ordinal_position`;

export const CONSTRAINTS_SQL = `
  SELECT cls.relname AS "table", con.conname AS name,
         CASE con.contype WHEN 'p' THEN 'PRIMARY KEY' WHEN 'f' THEN 'FOREIGN KEY'
                          WHEN 'u' THEN 'UNIQUE' WHEN 'c' THEN 'CHECK' END AS type,
         pg_get_constraintdef(con.oid) AS definition
  FROM pg_constraint con
  JOIN pg_class cls ON cls.oid = con.conrelid
  JOIN pg_namespace n ON n.oid = cls.relnamespace
  WHERE n.nspname = 'public'
    AND cls.relname = ANY (ARRAY['customers','categories','products','orders','order_items'])
    AND con.contype IN ('p', 'f', 'u')
  ORDER BY cls.relname, con.contype DESC, con.conname`;

// How many rows the CALLER'S company has in each table (filtered by $1).
export const COUNTS_SQL = `
  SELECT 'customers' AS "table", count(*)::int AS rows FROM public.customers WHERE org_id = $1
  UNION ALL SELECT 'categories', count(*)::int FROM public.categories WHERE org_id = $1
  UNION ALL SELECT 'products', count(*)::int FROM public.products WHERE org_id = $1
  UNION ALL SELECT 'orders', count(*)::int FROM public.orders WHERE org_id = $1
  UNION ALL SELECT 'order_items', count(*)::int FROM public.order_items WHERE org_id = $1`;

export const COMPARE_TOPICS = ["total_revenue", "revenue_by_city", "product_prices"] as const;
export type CompareTopic = (typeof COMPARE_TOPICS)[number];

const NORMALIZED_P = "WITH p AS (SELECT $1::text AS org) ";

export const COMPARE: Record<CompareTopic, { flat: string; normalized: string }> = {
  total_revenue: {
    flat: `SELECT round(sum(quantity * unit_price), 2)::float8 AS revenue, count(DISTINCT order_no)::int AS orders
           FROM staging.flat_sales`,
    normalized:
      NORMALIZED_P +
      `SELECT round(sum(oi.quantity * oi.unit_price), 2)::float8 AS revenue, count(DISTINCT o.order_id)::int AS orders
       FROM p
       JOIN public.orders o ON o.org_id = p.org
       JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id`,
  },
  revenue_by_city: {
    flat: `SELECT customer_city AS city, round(sum(quantity * unit_price), 2)::float8 AS revenue
           FROM staging.flat_sales GROUP BY customer_city ORDER BY customer_city`,
    normalized:
      NORMALIZED_P +
      `SELECT cu.city, round(sum(oi.quantity * oi.unit_price), 2)::float8 AS revenue
       FROM p
       JOIN public.orders o ON o.org_id = p.org
       JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       JOIN public.customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
       GROUP BY cu.city ORDER BY cu.city`,
  },
  product_prices: {
    flat: `SELECT product_name AS product, string_agg(DISTINCT unit_price::text, ' / ' ORDER BY unit_price::text) AS prices
           FROM staging.flat_sales
           WHERE product_name NOT LIKE '%,%' AND product_name NOT LIKE '%;%'
           GROUP BY product_name HAVING count(DISTINCT unit_price) > 1 ORDER BY product_name`,
    normalized:
      NORMALIZED_P +
      `SELECT pr.name AS product, pr.list_price::float8 AS catalogue_price,
              string_agg(DISTINCT oi.unit_price::text, ' / ' ORDER BY oi.unit_price::text) AS prices_charged
       FROM p
       JOIN public.products pr ON pr.org_id = p.org
       JOIN public.order_items oi ON oi.org_id = pr.org_id AND oi.product_id = pr.product_id
       GROUP BY pr.name, pr.list_price
       HAVING count(DISTINCT oi.unit_price) > 1 ORDER BY pr.name`,
  },
};

// The anomalies the flat table has, whatever the topic. Fixed SQL, flat table only.
export const FLAT_ANOMALIES = {
  customersWithSeveralCities: `
    SELECT customer_name AS customer, string_agg(DISTINCT customer_city, ' / ' ORDER BY customer_city) AS cities
    FROM staging.flat_sales GROUP BY customer_email, customer_name
    HAVING count(DISTINCT customer_city) > 1 ORDER BY customer_name`,
  cellsWithSeveralProducts: `
    SELECT order_no, product_name FROM staging.flat_sales
    WHERE product_name LIKE '%,%' OR product_name LIKE '%;%' ORDER BY order_no`,
} as const;


// ---- list_orders and get_sales_summary (step 06) ------------------------------------
// Same rules as questions.ts: fixed text, values only through $1..$n, and every table is
// joined on org_id. $1 is always the caller's company, never tool input.

// One page of orders, newest first. Parameters:
//   $1 company  $2 from-date  $3 to-date  $4 customer-name part  $5 product-name part
//   $6 cursor date  $7 cursor order id  $8 page size
// Keyset paging: "everything older than the last row you saw". Unlike OFFSET it never
// skips or repeats a row when new orders arrive between pages. (order_date, order_id) is
// unique, so the order is stable. strpos(lower(..)) is a plain "contains" check, so a
// "%" or "_" typed by the model is just a character, never a wildcard.
export const LIST_ORDERS_SQL = `
  WITH p AS (SELECT $1::text AS org, $2::date AS d_from, $3::date AS d_to, $4::text AS cust,
                    $5::text AS prod, $6::date AS c_date, $7::bigint AS c_id, $8::int AS lim)
  SELECT o.order_id::text AS order_id, o.order_no, to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
         cu.name AS customer, cu.city, count(*)::int AS lines, sum(oi.quantity)::int AS units,
         round(sum(oi.quantity * oi.unit_price), 2)::float8 AS total
  FROM p
  JOIN public.orders o ON o.org_id = p.org
  JOIN public.customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
  JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
  WHERE (p.d_from IS NULL OR o.order_date >= p.d_from)
    AND (p.d_to IS NULL OR o.order_date <= p.d_to)
    AND (p.cust IS NULL OR strpos(lower(cu.name), lower(p.cust)) > 0)
    AND (p.prod IS NULL OR EXISTS (
          SELECT 1 FROM public.order_items x
          JOIN public.products pr ON pr.org_id = x.org_id AND pr.product_id = x.product_id
          WHERE x.org_id = o.org_id AND x.order_id = o.order_id
            AND strpos(lower(pr.name), lower(p.prod)) > 0))
    AND (p.c_date IS NULL OR (o.order_date, o.order_id) < (p.c_date, p.c_id))
  GROUP BY o.org_id, o.order_id, o.order_no, o.order_date, cu.name, cu.city
  ORDER BY o.order_date DESC, o.order_id DESC
  LIMIT (SELECT lim FROM p)`;

// The grand totals for get_sales_summary. $1 company, $2 from-date, $3 to-date.
export const SUMMARY_TOTALS_SQL = `
  WITH p AS (SELECT $1::text AS org, $2::date AS d_from, $3::date AS d_to)
  SELECT coalesce(round(sum(oi.quantity * oi.unit_price), 2), 0)::float8 AS revenue,
         count(DISTINCT o.order_id)::int AS orders,
         coalesce(sum(oi.quantity), 0)::int AS units
  FROM p
  JOIN public.orders o ON o.org_id = p.org
  JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
  WHERE (p.d_from IS NULL OR o.order_date >= p.d_from) AND (p.d_to IS NULL OR o.order_date <= p.d_to)`;

// ---- create_order (step 06) -----------------------------------------------------------
// The four statements of one transaction. $1 is always the caller's company.
export const CREATE_ORDER_SQL = {
  // $1 company, $2 email. Finds the customer inside the caller's company only.
  customer: `
    SELECT customer_id::text AS customer_id, name, city FROM public.customers
    WHERE org_id = $1 AND lower(email) = lower($2)`,
  // $1 company, $2 lower-case product names. Which of the asked products exist, with today's list price.
  products: `
    SELECT lower(name) AS key, name, product_id::text AS product_id, list_price::float8 AS list_price
    FROM public.products WHERE org_id = $1 AND lower(name) = ANY ($2::text[])`,
  // $1 company, $2 customer id, $3 date or NULL (today). The order number is made here, never typed in.
  order: `
    INSERT INTO public.orders (org_id, order_no, customer_id, order_date)
    VALUES ($1, 'MCP-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)), $2::bigint, coalesce($3::date, current_date))
    RETURNING order_id::text AS order_id, order_no, to_char(order_date, 'YYYY-MM-DD') AS order_date`,
  // $1 company, $2 order id, $3 lower-case names, $4 quantities (same order). The price is COPIED
  // from the catalogue now, so later catalogue changes never rewrite this order.
  items: `
    INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
    SELECT $1, $2::bigint, pr.product_id, t.qty, pr.list_price
    FROM unnest($3::text[], $4::int[]) AS t(key, qty)
    JOIN public.products pr ON pr.org_id = $1 AND lower(pr.name) = t.key
    RETURNING product_id::text AS product_id, quantity, unit_price::float8 AS unit_price`,
} as const;
