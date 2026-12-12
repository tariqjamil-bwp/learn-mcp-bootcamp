-- Migration 0006: move the data from the 2NF staging tables into the final 3NF tables,
-- as a demo company whose org_id is 'demo'. A seed script (later) copies it into your own
-- company, so your signed-in account can see it. The demo company is never shown to
-- anyone else: every query filters by the caller's own org_id.

-- One customer row per email. Ali Traders had two cities; we keep the most recent one,
-- because the later orders show the company moved from Lahore to Islamabad.
INSERT INTO public.customers (org_id, name, email, city)
SELECT DISTINCT ON (customer_email) 'demo', customer_name, customer_email, customer_city
FROM staging.orders_2nf
ORDER BY customer_email, order_date DESC, order_no DESC;

INSERT INTO public.categories (org_id, name)
SELECT DISTINCT 'demo', category FROM staging.products_2nf;

INSERT INTO public.products (org_id, category_id, name, list_price)
SELECT 'demo', c.category_id, p.product_name, p.list_price
FROM staging.products_2nf p
JOIN public.categories c ON c.org_id = 'demo' AND c.name = p.category;

INSERT INTO public.orders (org_id, order_no, customer_id, order_date)
SELECT 'demo', o.order_no, c.customer_id, o.order_date
FROM staging.orders_2nf o
JOIN public.customers c ON c.org_id = 'demo' AND c.email = o.customer_email;

INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT 'demo', o.order_id, p.product_id, l.quantity, l.unit_price
FROM staging.order_lines_2nf l
JOIN public.orders   o ON o.org_id = 'demo' AND o.order_no = l.order_no
JOIN public.products p ON p.org_id = 'demo' AND p.name = l.product_name;

-- Safety check: nothing lost on the way.
DO $$
DECLARE a numeric; b numeric; n1 int; n2 int;
BEGIN
  SELECT sum(unit_price * quantity), count(*) INTO a, n1 FROM staging.order_lines_2nf;
  SELECT sum(unit_price * quantity), count(*) INTO b, n2 FROM public.order_items WHERE org_id = 'demo';
  IF a <> b OR n1 <> n2 THEN
    RAISE EXCEPTION 'demo load lost data: totals % vs %, lines % vs %', a, b, n1, n2;
  END IF;
END $$;
