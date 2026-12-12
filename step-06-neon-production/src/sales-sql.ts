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

