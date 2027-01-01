// MCP Apps: the screens (ui:// resources) that tools can point to.
//
// A tool does not return HTML. It returns data, and its _meta.ui.resourceUri names a screen. The host
// reads that resource once, shows it in a sandboxed iframe, and passes the tool's result into it.
//
// Tenant rule: these pages hold NO company data. The same HTML goes to every company, and the rows
// arrive only in tool results, which are built from the verified token (tenant.ts).
import type { McpServer } from "@modelcontextprotocol/server";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { WIDGET_HTML } from "./widgets.generated";

export const ORDERS_TABLE_URI = "ui://stockroom/orders-table.html";
export const SALES_CHART_URI = "ui://stockroom/sales-chart.html";
export const ORDER_FORM_URI = "ui://stockroom/order-form.html";
export const TASK_STATUS_URI = "ui://stockroom/task-status.html";
export const DASHBOARD_URI = "ui://stockroom/dashboard.html";
export const PLAN_URI = "ui://stockroom/plan.html";

// widget folder name (widgets/<name>/), screen address, and a short description for the resource list.
const SCREENS = [
  { widget: "orders-table", title: "Orders table", uri: ORDERS_TABLE_URI, description: "A table of the company's orders, shown when list_orders is called." },
  { widget: "sales-chart", title: "Sales chart", uri: SALES_CHART_URI, description: "Bars of revenue by month, product or customer, shown when get_sales_summary is called." },
  { widget: "order-form", title: "Order form", uri: ORDER_FORM_URI, description: "A form that records a new order, shown when new_order_form is called." },
  { widget: "dashboard", title: "Sales dashboard", uri: DASHBOARD_URI, description: "KPI cards, a chart and a table built from the company's sales, shown when show_dashboard is called." },
  { widget: "plan", title: "Plan and usage", uri: PLAN_URI, description: "The company's plan and how much of the month is used, shown when get_my_plan is called. It has no checkout." },
  { widget: "task-status", title: "Task status", uri: TASK_STATUS_URI, description: "Progress of a sales report task, then the finished report, shown when generate_sales_report is called." },
] as const;

export function registerWidgetResources(server: Pick<McpServer, "registerResource">): void {
  for (const { widget, title, uri: screenUri, description } of SCREENS) {
    registerAppResource(server, title, screenUri, { description }, async (uri) => {
      const html = WIDGET_HTML[widget];
      if (!html) throw new Error(`${widget} widget is missing: run npm run build:widgets`);
      // No _meta.ui.csp: the widgets need no outside servers, so the default (block everything) applies.
      return { contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: html }] };
    });
  }
}
