// The ten business questions behind the answer_business_question tool.
//
// RULES (these are what keep one company's data away from another):
//  1. The SQL text is fixed. The model only picks a NAME from this list.
//  2. Parameter $1 is always the caller's company id (org_id), taken from the verified
//     token in identity.ts. It never comes from tool input.
//  3. Every table is joined on org_id, so a row of another company can never be reached,
//     even if a foreign key were wrong.
//
// Parameters, in order: $1 company, $2 from-date (or NULL), $3 to-date (or NULL), $4 row limit.
// Every query starts with the same "p" row so all four parameters are always used.
const P = "WITH p AS (SELECT $1::text AS org, $2::date AS d_from, $3::date AS d_to, $4::int AS lim) ";
const IN_RANGE = "(p.d_from IS NULL OR o.order_date >= p.d_from) AND (p.d_to IS NULL OR o.order_date <= p.d_to)";
const LIMIT = "LIMIT (SELECT lim FROM p)";
const LINE_TOTAL = "round(sum(oi.quantity * oi.unit_price), 2)::float8";

export type Question = { title: string; description: string; sql: string };

export const QUESTIONS = {
  monthly_revenue: {
    title: "Monthly revenue",
    description: "Revenue and number of orders for each month. Use `from` and `to` to limit the months.",
    sql:
      P +
      `SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
              ${LINE_TOTAL} AS revenue,
              count(DISTINCT o.order_id)::int AS orders
       FROM p
       JOIN public.orders o ON o.org_id = p.org
       JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       WHERE ${IN_RANGE}
       GROUP BY 1 ORDER BY 1 LIMIT 120`,
  },
  top_products: {
    title: "Top products by revenue",
    description: "The products that earned the most, with units sold. `limit` sets how many (default 5).",
    sql:
      P +
      `SELECT pr.name AS product, c.name AS category,
              sum(oi.quantity)::int AS units, ${LINE_TOTAL} AS revenue
       FROM p
       JOIN public.orders o ON o.org_id = p.org
       JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       JOIN public.products pr ON pr.org_id = oi.org_id AND pr.product_id = oi.product_id
       JOIN public.categories c ON c.org_id = pr.org_id AND c.category_id = pr.category_id
       WHERE ${IN_RANGE}
       GROUP BY pr.name, c.name ORDER BY revenue DESC, product ${LIMIT}`,
  },
  best_customers: {
    title: "Best customers by revenue",
    description: "The customers who spent the most, with their city and number of orders. `limit` sets how many (default 5).",
    sql:
      P +
      `SELECT cu.name AS customer, cu.city, count(DISTINCT o.order_id)::int AS orders, ${LINE_TOTAL} AS revenue
       FROM p
       JOIN public.orders o ON o.org_id = p.org
       JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       JOIN public.customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
       WHERE ${IN_RANGE}
       GROUP BY cu.name, cu.city ORDER BY revenue DESC, customer ${LIMIT}`,
  },
  revenue_by_category: {
    title: "Revenue by category",
    description: "Revenue and units sold for each product category.",
    sql:
      P +
      `SELECT c.name AS category, sum(oi.quantity)::int AS units, ${LINE_TOTAL} AS revenue
       FROM p
       JOIN public.orders o ON o.org_id = p.org
       JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       JOIN public.products pr ON pr.org_id = oi.org_id AND pr.product_id = oi.product_id
       JOIN public.categories c ON c.org_id = pr.org_id AND c.category_id = pr.category_id
       WHERE ${IN_RANGE}
       GROUP BY c.name ORDER BY revenue DESC, category LIMIT 50`,
  },
  revenue_by_city: {
    title: "Revenue by customer city",
    description: "Revenue and number of customers for each city (the customer's current city).",
    sql:
      P +
      `SELECT cu.city, count(DISTINCT cu.customer_id)::int AS customers, ${LINE_TOTAL} AS revenue
       FROM p
       JOIN public.orders o ON o.org_id = p.org
       JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       JOIN public.customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
       WHERE ${IN_RANGE}
       GROUP BY cu.city ORDER BY revenue DESC, city LIMIT 100`,
  },
  average_order_value: {
    title: "Average order value by month",
    description: "The average amount of one order, for each month.",
    sql:
      P +
      `SELECT month, orders, round(revenue / orders, 2)::float8 AS average_order_value
       FROM (
         SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
                count(DISTINCT o.order_id)::int AS orders,
                sum(oi.quantity * oi.unit_price) AS revenue
         FROM p
         JOIN public.orders o ON o.org_id = p.org
         JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
         WHERE ${IN_RANGE}
         GROUP BY 1
       ) t
       ORDER BY month LIMIT 120`,
  },
  inactive_customers: {
    title: "Customers who stopped ordering",
    description:
      "Customers whose last order was before the `from` date (default: more than 60 days before the company's newest order). Good for 'who should I call?'.",
    sql:
      P +
      `SELECT cu.name AS customer, cu.city, max(o.order_date)::text AS last_order
       FROM p
       JOIN public.customers cu ON cu.org_id = p.org
       JOIN public.orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
       GROUP BY cu.org_id, cu.customer_id, cu.name, cu.city
       HAVING max(o.order_date) < COALESCE(
         (SELECT d_from FROM p),
         (SELECT max(o2.order_date) FROM public.orders o2 WHERE o2.org_id = (SELECT org FROM p)) - 60
       )
       ORDER BY max(o.order_date), customer ${LIMIT}`,
  },
  products_never_sold: {
    title: "Products that never sold",
    description: "Catalogue products that appear on no order.",
    sql:
      P +
      `SELECT pr.name AS product, c.name AS category, pr.list_price::float8 AS list_price
       FROM p
       JOIN public.products pr ON pr.org_id = p.org
       JOIN public.categories c ON c.org_id = pr.org_id AND c.category_id = pr.category_id
       WHERE NOT EXISTS (
         SELECT 1 FROM public.order_items oi WHERE oi.org_id = pr.org_id AND oi.product_id = pr.product_id
       )
       ORDER BY pr.name ${LIMIT}`,
  },
  price_vs_list: {
    title: "Prices charged vs catalogue price",
    description:
      "Products that were sold at a price different from today's catalogue price. Shows why order_items keeps its own copy of the price.",
    sql:
      P +
      `SELECT pr.name AS product, pr.list_price::float8 AS list_price,
              min(oi.unit_price)::float8 AS lowest_charged, max(oi.unit_price)::float8 AS highest_charged,
              count(*)::int AS lines
       FROM p
       JOIN public.order_items oi ON oi.org_id = p.org
       JOIN public.products pr ON pr.org_id = oi.org_id AND pr.product_id = oi.product_id
       JOIN public.orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
       WHERE ${IN_RANGE}
       GROUP BY pr.name, pr.list_price
       HAVING min(oi.unit_price) <> pr.list_price OR max(oi.unit_price) <> pr.list_price
       ORDER BY pr.name ${LIMIT}`,
  },
  largest_orders: {
    title: "Largest orders",
    description: "The biggest single orders by total value. `limit` sets how many (default 5).",
    sql:
      P +
      `SELECT o.order_no, o.order_date::text AS order_date, cu.name AS customer,
              ${LINE_TOTAL} AS total, count(*)::int AS lines
       FROM p
       JOIN public.orders o ON o.org_id = p.org
       JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       JOIN public.customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
       WHERE ${IN_RANGE}
       GROUP BY o.org_id, o.order_id, o.order_no, o.order_date, cu.name
       ORDER BY total DESC, o.order_no ${LIMIT}`,
  },
} as const satisfies Record<string, Question>;

export type QuestionName = keyof typeof QUESTIONS;
// z.enum needs a non-empty tuple of names.
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];
