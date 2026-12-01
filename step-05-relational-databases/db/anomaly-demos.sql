-- Anomaly demos for staging.flat_sales. This is NOT a migration: paste one block at a
-- time into the Neon SQL Editor (branch: dev). Every block that changes data ends with
-- ROLLBACK, so nothing is saved and you can run it again.

-- 0. Existing mess in the data (read-only) ---------------------------------------

-- Customers that appear with more than one city:
SELECT customer_email, count(DISTINCT customer_city) AS cities, array_agg(DISTINCT customer_city) AS city_list
FROM staging.flat_sales GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1;

-- Products that appear with more than one price:
SELECT product_name, count(DISTINCT unit_price) AS prices, array_agg(DISTINCT unit_price) AS price_list
FROM staging.flat_sales GROUP BY product_name HAVING count(DISTINCT unit_price) > 1;

-- Cells that hold several products (breaks 1NF):
SELECT order_no, product_name FROM staging.flat_sales
WHERE product_name LIKE '%,%' OR product_name LIKE '%;%';

-- 1. UPDATE anomaly: one fact, many copies -------------------------------------
-- Karachi Foods moves to Lahore. We update only ONE of its rows (as a tired person would).
BEGIN;
UPDATE staging.flat_sales SET customer_city = 'Lahore'
WHERE ctid = (SELECT ctid FROM staging.flat_sales WHERE customer_email = 'orders@karachifoods.example' LIMIT 1);
SELECT customer_city, count(*) FROM staging.flat_sales
WHERE customer_email = 'orders@karachifoods.example' GROUP BY customer_city;   -- two cities now
ROLLBACK;

-- 2. INSERT anomaly: a fact cannot exist alone ---------------------------------
-- We want to record a new product "Salt 1kg" before anyone buys it. The only place for it
-- is a sales row, so we must invent an order, a customer and a quantity (or leave NULLs).
BEGIN;
INSERT INTO staging.flat_sales (product_name, category, unit_price) VALUES ('Salt 1kg', 'Grocery', 90);
SELECT count(*) AS junk_rows FROM staging.flat_sales WHERE order_no IS NULL;   -- a fake "sale" with no order
ROLLBACK;

-- 3. DELETE anomaly: deleting one fact erases another --------------------------
-- Okara Organics has exactly one order, and Gift Hamper Deluxe is sold only in it.
-- Cancel that order and both the customer and the product vanish from the database.
BEGIN;
SELECT count(*) AS okara_rows_before FROM staging.flat_sales WHERE customer_email = 'hello@okaraorganics.example';
DELETE FROM staging.flat_sales WHERE order_no = (
  SELECT order_no FROM staging.flat_sales WHERE customer_email = 'hello@okaraorganics.example');
SELECT
  (SELECT count(*) FROM staging.flat_sales WHERE customer_email = 'hello@okaraorganics.example') AS okara_rows_after,
  (SELECT count(*) FROM staging.flat_sales WHERE product_name = 'Gift Hamper Deluxe') AS hamper_rows_after;  -- both 0: facts lost
ROLLBACK;
