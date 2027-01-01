// The part every widget repeats: connect to the host, wait for the tool result, turn it into data.
// `read` checks the result's shape and returns null when it is not what this widget draws.
// The page holds no data and sends no company id: everything arrives in the tool result, which the server
// built from the verified token.
import { useState } from "react";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";

export function useToolResult<T>(appName: string, read: (result: { structuredContent?: unknown }) => T | null, failMessage: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { app } = useApp({
    appInfo: { name: appName, version: "1.0.0" },
    capabilities: {},
    autoResize: true,
    onAppCreated: (a) => {
      a.ontoolresult = (r) => {
        const value = read(r);
        if (r.isError || value === null) {
          setError(r.content?.find((c) => c.type === "text")?.text ?? failMessage);
          return;
        }
        setError(null);
        setData(value);
      };
    },
  });
  // Colours and fonts come from the host (Claude or ChatGPT), so the screen matches either one, light or dark.
  useHostStyles(app, app?.getHostContext());
  return { data, error, app };
}
