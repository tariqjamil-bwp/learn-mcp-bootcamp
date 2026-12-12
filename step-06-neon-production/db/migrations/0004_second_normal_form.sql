-- Migration 0004: SECOND NORMAL FORM (2NF)
--
-- Rule: the table is in 1NF, and every non-key column depends on the WHOLE key,
-- not just a part of it. (Only matters when the key has more than one column.)
--
-- staging.sales_1nf has the key (order_no, product_name). Look at what each column needs:
--   order_date, customer_name, customer_email, customer_city  -> need only order_no
--   category                                                  -> needs only product_name
--   quantity                                                  -> needs BOTH (how many of THIS product on THIS order)
--   unit_price                                                -> the price charged on THIS line (kept per line on purpose)
-- The first two groups depend on PART of the key. That is the 2NF violation, and it is why
-- the customer's city is repeated on every line of an order.
--
-- Fix: give each part of the key its own table.
--   orders_2nf       one row per order           (order facts)
--   products_2nf     one row per product         (product facts)
--   order_lines_2nf  one row per product-on-order (quantity and the price charged)

CREATE TABLE staging.orders_2nf (
  order_no       text PRIMARY KEY,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL
);

CREATE TABLE staging.products_2nf (
  product_name text PRIMARY KEY,
  category     text NOT NULL,
  -- The current catalogue price. The old spreadsheet had two prices for Basmati Rice 5kg
  -- (1850 and 1950). The higher one is the newer price list, so we keep it here.
  list_price   numeric(10,2) NOT NULL CHECK (list_price >= 0)
);

CREATE TABLE staging.order_lines_2nf (
  order_no     text    NOT NULL REFERENCES staging.orders_2nf (order_no),
  product_name text    NOT NULL REFERENCES staging.products_2nf (product_name),
  quantity     integer NOT NULL CHECK (quantity > 0),
  -- A copy on purpose: the price actually charged on this line. It must not change
  -- when the catalogue price changes later.
  unit_price   numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (order_no, product_name)
);

-- DISTINCT collapses the repeated order facts into one row per order. If two lines of one
-- order disagreed (different date or city), the PRIMARY KEY would reject it and this
-- whole migration would fail instead of silently picking one.
INSERT INTO staging.orders_2nf
SELECT DISTINCT order_no, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

INSERT INTO staging.products_2nf
SELECT product_name, min(category), max(unit_price)
FROM staging.sales_1nf
GROUP BY product_name;

INSERT INTO staging.order_lines_2nf
SELECT order_no, product_name, quantity, unit_price
FROM staging.sales_1nf;

-- Safety check: the money and the line count must match the 1NF table exactly.
DO $$
DECLARE a numeric; b numeric; n1 int; n2 int;
BEGIN
  SELECT sum(unit_price * quantity), count(*) INTO a, n1 FROM staging.sales_1nf;
  SELECT sum(unit_price * quantity), count(*) INTO b, n2 FROM staging.order_lines_2nf;
  IF a <> b OR n1 <> n2 THEN
    RAISE EXCEPTION '2NF load lost data: totals % vs %, lines % vs %', a, b, n1, n2;
  END IF;
END $$;
