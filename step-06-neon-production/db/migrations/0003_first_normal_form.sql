-- Migration 0003: FIRST NORMAL FORM (1NF)
--
-- Rule: every cell holds ONE value, and every row can be found by a key.
--
-- What breaks the rule in staging.flat_sales:
--   * four rows hold several products in one cell, e.g. product_name = 'Tea 500g, Sugar 1kg'
--     (and category = 'Beverages, Grocery', with one summed price);
--   * there is no key at all, so nothing stops a duplicate row.
--
-- Fix: one row per product on an order, and a composite primary key (order_no, product_name).
-- The new table is still "wide" (customer and product facts are still repeated): that is
-- fixed by 2NF and 3NF. We only make the cells atomic here.
CREATE TABLE staging.sales_1nf (
  order_no       text          NOT NULL,
  order_date     date          NOT NULL,
  customer_name  text          NOT NULL,
  customer_email text          NOT NULL,
  customer_city  text          NOT NULL,
  product_name   text          NOT NULL,
  category       text          NOT NULL,
  unit_price     numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  quantity       integer       NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_no, product_name)
);

-- 1. Rows that already hold one product per cell are copied as they are.
INSERT INTO staging.sales_1nf
SELECT order_no, order_date, customer_name, customer_email, customer_city,
       product_name, category, unit_price, quantity
FROM staging.flat_sales
WHERE product_name NOT LIKE '%,%' AND product_name NOT LIKE '%;%';

-- 2. The four multi-product cells are split by hand: we know each product's own
--    category and price from the other rows (the prices add up to the old summed price).
INSERT INTO staging.sales_1nf
SELECT f.order_no, f.order_date, f.customer_name, f.customer_email, f.customer_city,
       v.product_name, v.category, v.unit_price, 1
FROM staging.flat_sales f
JOIN (VALUES
  ('Tea 500g, Sugar 1kg',                    'Tea 500g',             'Beverages', 980.00),
  ('Tea 500g, Sugar 1kg',                    'Sugar 1kg',            'Grocery',   170.00),
  ('Dish Soap 750ml; Floor Cleaner 2L',      'Dish Soap 750ml',      'Cleaning',  290.00),
  ('Dish Soap 750ml; Floor Cleaner 2L',      'Floor Cleaner 2L',     'Cleaning',  610.00),
  ('Frozen Peas 1kg, Chicken Nuggets 1kg',   'Frozen Peas 1kg',      'Frozen',    430.00),
  ('Frozen Peas 1kg, Chicken Nuggets 1kg',   'Chicken Nuggets 1kg',  'Frozen',   1150.00),
  ('Biscuits Family Pack, Orange Juice 1L',  'Biscuits Family Pack', 'Snacks',    240.00),
  ('Biscuits Family Pack, Orange Juice 1L',  'Orange Juice 1L',      'Beverages', 320.00)
) AS v(cell, product_name, category, unit_price) ON v.cell = f.product_name;

-- 3. Safety check: the money must add up exactly like the old table. If not, this
--    migration fails and is rolled back.
DO $$
DECLARE old_total numeric; new_total numeric; old_orders int; new_orders int;
BEGIN
  SELECT sum(unit_price * quantity), count(DISTINCT order_no) INTO old_total, old_orders FROM staging.flat_sales;
  SELECT sum(unit_price * quantity), count(DISTINCT order_no) INTO new_total, new_orders FROM staging.sales_1nf;
  IF old_total <> new_total OR old_orders <> new_orders THEN
    RAISE EXCEPTION '1NF load lost data: totals % vs %, orders % vs %', old_total, new_total, old_orders, new_orders;
  END IF;
END $$;
