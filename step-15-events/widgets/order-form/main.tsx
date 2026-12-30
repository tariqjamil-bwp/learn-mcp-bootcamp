// OrderForm: a form that records a new order by calling create_order THROUGH THE HOST.
//
// Safety notes:
// - The form sends only what the person typed (customer email, products, quantities, date). It never
//   sends a company or user id. create_order takes the company from the verified token and checks every
//   customer and product against that company, so the form cannot reach another company's data.
// - create_order is not idempotent (a repeat makes another order), so the button is locked while the
//   call runs, and after success the form is replaced by a receipt. Starting another order is a click.
import { StrictMode, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import "../shared/base.css";
import "./style.css";

type Line = { product: string; quantity: string };
type Receipt = { orderNo: string; orderDate: string; customer: string; total: number; lines: { product: string; quantity: number; lineTotal: number }[] };

const MAX_LINES = 20; // same limit as create_order
const emptyLine = (): Line => ({ product: "", quantity: "1" });
const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function readReceipt(result: { structuredContent?: unknown }): Receipt | null {
  const r = result.structuredContent as Partial<Receipt> | undefined;
  if (!r || typeof r.orderNo !== "string" || !Array.isArray(r.lines)) return null;
  return {
    orderNo: r.orderNo, orderDate: String(r.orderDate ?? ""), customer: String(r.customer ?? ""), total: Number(r.total ?? 0),
    lines: r.lines.map((l) => ({ product: String(l.product), quantity: Number(l.quantity), lineTotal: Number(l.lineTotal) })),
  };
}

function OrderForm() {
  const [email, setEmail] = useState("");
  const [date, setDate] = useState("");
  const [lines, setLines] = useState<Line[]>([emptyLine()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);

  const { app } = useApp({ appInfo: { name: "OrderForm", version: "1.0.0" }, capabilities: {}, autoResize: true });
  useHostStyles(app, app?.getHostContext());

  const setLine = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!app || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await app.callServerTool({
        name: "create_order",
        arguments: {
          customer_email: email.trim(),
          items: lines.map((l) => ({ product: l.product.trim(), quantity: Number(l.quantity) })),
          ...(date ? { order_date: date } : {}),
        },
      });
      const done = readReceipt(r);
      if (r.isError || !done) {
        // The server's message says what to fix (unknown customer, unknown product...). Show it as is.
        setError(r.content?.find((c) => c.type === "text")?.text ?? "The order could not be saved.");
        return;
      }
      setReceipt(done);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The order could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  function startAgain() {
    setEmail(""); setDate(""); setLines([emptyLine()]); setError(null); setReceipt(null);
  }

  if (receipt) {
    return (
      <div className="receipt" role="status">
        <strong>Order {receipt.orderNo} saved</strong>
        <div className="muted">{receipt.customer}, {receipt.orderDate}</div>
        <ul>{receipt.lines.map((l) => <li key={l.product}>{l.quantity} × {l.product}: {money.format(l.lineTotal)}</li>)}</ul>
        <div>Total: <strong>{money.format(receipt.total)}</strong></div>
        <p><button type="button" onClick={startAgain}>New order</button></p>
      </div>
    );
  }

  return (
    <form onSubmit={submit}>
      <label>Customer email
        <input type="email" required maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="buyer@example.com" />
      </label>
      <label>Order date <span className="muted">(optional, defaults to today)</span>
        <input type="date" value={date} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setDate(e.target.value)} />
      </label>
      <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 6 }}>
        <legend>Items</legend>
        {lines.map((l, i) => (
          <div className="line" key={i}>
            <label>Product
              <input required maxLength={100} value={l.product} onChange={(e) => setLine(i, { product: e.target.value })} />
            </label>
            <label>Quantity
              <input required type="number" min={1} max={1000} step={1} value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} />
            </label>
            <button type="button" aria-label={`Remove item ${i + 1}`} disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>✕</button>
          </div>
        ))}
        <div><button type="button" disabled={lines.length >= MAX_LINES} onClick={() => setLines((ls) => [...ls, emptyLine()])}>Add item</button></div>
      </fieldset>
      {error && <p className="err" role="alert">{error}</p>}
      <div className="actions"><button type="submit" disabled={busy || !app}>{busy ? "Saving…" : "Create order"}</button></div>
    </form>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><OrderForm /></StrictMode>);
