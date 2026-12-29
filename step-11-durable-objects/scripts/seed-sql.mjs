// The statements that copy the demo company's sales data into another company.
// Shared by scripts/seed.mjs (which runs them on Neon) and scripts/check-db.mjs (which
// tests them). $1 is the company that RECEIVES the copy. 'demo' is the company that is copied.
//
// Safe to run twice: each statement skips rows that already exist (the UNIQUE (org_id, ...)
// constraints decide), so the second run adds nothing.
// Every row is copied with its org_id set to $1, and joined by org_id, so the copy
// can never point at a row of any other company.
export const SEED_STATEMENTS = [
  `INSERT INTO public.customers (org_id, name, email, city)
   SELECT $1, name, email, city FROM public.customers WHERE org_id = 'demo'
   ON CONFLICT (org_id, email) DO NOTHING`,

  `INSERT INTO public.categories (org_id, name)
   SELECT $1, name FROM public.categories WHERE org_id = 'demo'
   ON CONFLICT (org_id, name) DO NOTHING`,

  `INSERT INTO public.products (org_id, category_id, name, list_price)
   SELECT $1, mine.category_id, src.name, src.list_price
   FROM public.products src
   JOIN public.categories dc ON dc.org_id = src.org_id AND dc.category_id = src.category_id
   JOIN public.categories mine ON mine.org_id = $1 AND mine.name = dc.name
   WHERE src.org_id = 'demo'
   ON CONFLICT (org_id, name) DO NOTHING`,

  `INSERT INTO public.orders (org_id, order_no, customer_id, order_date)
   SELECT $1, src.order_no, mine.customer_id, src.order_date
   FROM public.orders src
   JOIN public.customers dc ON dc.org_id = src.org_id AND dc.customer_id = src.customer_id
   JOIN public.customers mine ON mine.org_id = $1 AND mine.email = dc.email
   WHERE src.org_id = 'demo'
   ON CONFLICT (org_id, order_no) DO NOTHING`,

  `INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
   SELECT $1, mo.order_id, mp.product_id, src.quantity, src.unit_price
   FROM public.order_items src
   JOIN public.orders so ON so.org_id = src.org_id AND so.order_id = src.order_id
   JOIN public.products sp ON sp.org_id = src.org_id AND sp.product_id = src.product_id
   JOIN public.orders mo ON mo.org_id = $1 AND mo.order_no = so.order_no
   JOIN public.products mp ON mp.org_id = $1 AND mp.name = sp.name
   WHERE src.org_id = 'demo'
   ON CONFLICT (org_id, order_id, product_id) DO NOTHING`,
];

// A company id from Better Auth looks like a short random string. Refuse anything odd,
// and never seed INTO the demo company itself.
export function checkOrgId(orgId) {
  if (typeof orgId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(orgId)) {
    throw new Error("The company id looks wrong. It should be 8 to 64 letters, digits, _ or -.");
  }
  if (orgId === "demo") throw new Error("'demo' is the source company. Use your own company id.");
}
