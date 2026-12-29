// The database half of `npm run embed`, kept apart from the script so check-db.mjs can run it
// against PGlite. `query(sql, params)` is any function that returns { rows }.
//
// Every statement runs as the Worker's role (stockroom_app) with the company set, so the same
// row-level security that protects the Worker protects this script. Each statement ALSO filters
// by org_id itself, in case the policies were ever wrong.
import { toVectorText } from "../src/embed-core.ts";
import { replaceDocument } from "../src/policy-write.ts";

// The script must log in AS stockroom_app (the Worker's role), never as the database owner.
// This stops with a clear message if the connection is anything else, or can skip the
// row-level security that protects each company.
export async function assertAppRole(query) {
  const { rows } = await query(
    "SELECT current_user AS name, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user",
  );
  const me = rows[0];
  if (me?.name !== "stockroom_app") throw new Error(`Connected as "${me?.name}", not stockroom_app. Use the app role's DATABASE_URL.`);
  if (me.rolsuper || me.rolbypassrls) throw new Error("The stockroom_app role can skip row-level security (superuser or BYPASSRLS). Refusing to write.");
}

// Runs fn in one transaction, as stockroom_app, for one company. All or nothing.
// `switchRole` is only for the PGlite check, which logs in as a superuser and so has to step
// down to stockroom_app. Real runs log in as stockroom_app already, and never switch.
export async function inTenantTransaction(query, orgId, fn, { switchRole = false } = {}) {
  await query("BEGIN");
  try {
    if (switchRole) await query("SET LOCAL ROLE stockroom_app");
    await assertAppRole(query);
    await query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn();
    await query("COMMIT");
    return result;
  } catch (error) {
    await query("ROLLBACK").catch(() => {});
    throw error;
  }
}

// The company's products and their categories, to build the text that gets embedded.
export async function readProducts(query, orgId, options) {
  return inTenantTransaction(query, orgId, async () => {
    const { rows } = await query(
      `SELECT p.product_id::text AS id, p.name, c.name AS category
         FROM public.products p
         JOIN public.categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
        WHERE p.org_id = $1
        ORDER BY p.product_id`,
      [orgId],
    );
    // A mistyped company id has no products. Stop here rather than write policies for a company
    // that does not exist.
    if (rows.length === 0) throw new Error(`No products found for company "${orgId}" in this database. Check the company id (and seed it first).`);
    return rows;
  }, options);
}

// documents: [{ id, title, passages: [{ line, content, vector }] }]   (vectors already embedded)
// products:  [{ id, vector }]
// Replaces each listed document completely (its old passages go, the version number goes up).
// Documents not listed are left alone.
export async function loadCompany(query, orgId, documents, products, options) {
  return inTenantTransaction(query, orgId, async () => {
    // Checked again here, inside the writing transaction, in case the first read was for another database.
    const { rows } = await query("SELECT 1 FROM public.products WHERE org_id = $1 LIMIT 1", [orgId]);
    if (rows.length === 0) throw new Error(`No products found for company "${orgId}" in this database. Nothing was written.`);
    // The same function the add_policy_document tool uses, so the SQL exists once.
    const run = async (sql, params) => (await query(sql, params)).rows;
    for (const doc of documents) {
      // false: the file's own title may change between runs and simply replaces the old one.
      await replaceDocument(run, orgId, doc, "embed script", false);
    }
    for (const product of products) {
      await query("UPDATE public.products SET description_embedding = $3::vector WHERE org_id = $1 AND product_id = $2::bigint", [
        orgId,
        product.id,
        toVectorText(product.vector),
      ]);
    }
    return { documents: documents.length, passages: documents.reduce((n, d) => n + d.passages.length, 0), products: products.length };
  }, options);
}
