# Step 02 in Python (study twin)

Local only. The TypeScript in `../src/` is what I deploy and submit.

```bash
cd step-02-tool-design/python
uv sync && uv run pytest -q
uv run python server.py   # http://127.0.0.1:8788/mcp
```

| Idea | TypeScript | Python |
| --- | --- | --- |
| Storage | Workers KV binding `env.NOTES` (`src/notes.ts`) | `NoteStore`, a JSON file (`notes.json`) standing in for KV |
| Reach the binding | `import { env } from "cloudflare:workers"` | module-level `STORE` object |
| Id input | `z.uuid()` | `uuid.UUID` |
| Date input | `z.iso.date()` | `datetime.date` |
| Number with default | `z.number().int().min(1).max(50).default(20)` | `Annotated[int, Field(ge=1, le=50)] = 20` |
| Recoverable error | `return { isError: true, content: [...] }` | `raise ToolError("...")` |
| Destructive hint | `annotations: { destructiveHint: true }` | `ToolAnnotations(destructiveHint=True)` |
