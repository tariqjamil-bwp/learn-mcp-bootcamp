// OrdersTable: shows the result of list_orders as a table, with a "Load more" button.
//
// Safety notes (this widget is the first screen that shows company data):
// - The page itself holds no data. All rows come from list_orders, which takes the company from the
//   verified sign-in token on the server. This widget never sends a company or user id.
// - "Load more" calls list_orders again through the host, so the same server checks run again.
// - Rows are rendered as React text, never as HTML, so a customer name cannot inject markup.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import "./style.css";

type Order = { orderNo: string; date: string; customer: string; city: string; lines: number; units: number; total: number };
type Page = { orders: Order[]; nextCursor: string | null };

// Server rows are untyped JSON, so check each field instead of trusting its shape.
const text = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function readPage(result: { structuredContent?: unknown }): Page | null {
  const sc = result.structuredContent as { orders?: unknown; nextCursor?: unknown } | undefined;
  if (!sc || !Array.isArray(sc.orders)) return null;
  const orders = sc.orders.map((r: Record<string, unknown>) => ({
    orderNo: text(r.order_no), date: text(r.order_date), customer: text(r.customer), city: text(r.city),
    lines: num(r.lines), units: num(r.units), total: num(r.total),
  }));
  return { orders, nextCursor: typeof sc.nextCursor === "string" ? sc.nextCursor : null };
}

const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function OrdersTable() {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  // The filters the model used, so "Load more" asks for the next page of the SAME search.
  const [filters, setFilters] = useState<Record<string, unknown>>({});

  const { app } = useApp({
    appInfo: { name: "OrdersTable", version: "1.0.0" },
    capabilities: {},
    autoResize: true,
    onAppCreated: (a) => {
      a.ontoolinput = (p) => {
        const { cursor: _cursor, ...rest } = p.arguments ?? {};
        setFilters(rest);
      };
      a.ontoolresult = (r) => {
        const page = readPage(r);
        if (r.isError || !page) {
          setError(r.content?.find((c) => c.type === "text")?.text ?? "The orders could not be shown.");
          return;
        }
        setError(null);
        setOrders(page.orders);
        setNextCursor(page.nextCursor);
      };
    },
  });
  useHostStyles(app, app?.getHostContext());

  async function loadMore() {
    if (!app || !nextCursor) return;
    setLoadingMore(true);
    try {
      const r = await app.callServerTool({ name: "list_orders", arguments: { ...filters, cursor: nextCursor } });
      const page = readPage(r);
      if (r.isError || !page) throw new Error(r.content?.find((c) => c.type === "text")?.text ?? "Could not load more orders.");
      setOrders((old) => [...(old ?? []), ...page.orders]);
      setNextCursor(page.nextCursor);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load more orders.");
    } finally {
      setLoadingMore(false);
    }
  }

  if (error) return <p className="msg err" role="alert">{error}</p>;
  if (!orders) return <p className="msg">Loading orders…</p>;
  if (orders.length === 0) return <p className="msg">No orders match.</p>;

  return (
    <div className="wrap">
      <table>
        <caption>{orders.length} order(s), newest first</caption>
        <thead>
          <tr>
            <th scope="col">Order</th><th scope="col">Date</th><th scope="col">Customer</th><th scope="col">City</th>
            <th scope="col" className="num">Lines</th><th scope="col" className="num">Units</th><th scope="col" className="num">Total</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((o) => (
            <tr key={o.orderNo}>
              <td>{o.orderNo}</td><td>{o.date}</td><td>{o.customer}</td><td>{o.city}</td>
              <td className="num">{o.lines}</td><td className="num">{o.units}</td><td className="num">{money.format(o.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {nextCursor && <button onClick={loadMore} disabled={loadingMore}>{loadingMore ? "Loading…" : "Load more"}</button>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><OrdersTable /></StrictMode>);
