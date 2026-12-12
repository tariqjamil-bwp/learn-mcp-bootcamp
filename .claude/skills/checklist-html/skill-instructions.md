# checklist-html skill

## Description

Generates a professional HTML todo list artifact with grid layout, tickable checkboxes, and horizontal separator lines. Designed as a **general-purpose skill** that can be used for any bootcamp step or project, not hardcoded to a single project.

## Parameters (via environment or skill invocation)

The skill can be invoked with optional parameters to customize the checklist:

- `STEP_NUMBER` - The step number (e.g., "06", "07", "21")
- `STEP_TITLE` - The step title (e.g., "Production Data Tools on Neon", "Multi-Tenant MCP Servers")
- `PHASES` - JSON array of phase configurations, each with:
  - `number` - phase number
  - `title` - phase title
  - `items` - array of item descriptions
- `OUTPUT_FILE` - path for the generated HTML (default: `step-NN-todos.html`)

If no parameters are provided, the skill defaults to Step 06 format for backward compatibility.

## Output

Generates an HTML file with:

- **Grid layout** with responsive columns (3→1 as screen narrows)
- **Tickable checkboxes** (`<input type="checkbox">`) that fill green (--done: #27ae60) when checked
- **Horizontal grid lines** between items via CSS `border-bottom` and `::after` pseudo-element
- **Colored phase headers** with 3px accent borders
- **Professional styling** with muted text and subtle borders
- **Responsive design** (adapts from 3 columns on wide screens to 1 on mobile)
- **No "Neon password is dead" warning** — Phase 0 status is configurable

## Structure

The HTML contains these sections:

1. **Project header** — Step number and title
2. **7 phases** (or configurable number), each with:
   - Colored header bar
   - Grid of todo items with checkboxes
   - Horizontal separator lines between items
3. **Footer** — artifact metadata

Each item has a checkbox that the learner can tick as they complete the work. The HTML artifact serves as a living checklist that can be opened in any browser during the build process.

## General Usage

```bash
# Default (Step 06 format - backward compatible)
skill checklist-html

# With custom step number and title
STEP_NUMBER=09 STEP_TITLE="Generative UI with MCP Apps" skill checklist-html

# With custom phases (full control)
PHASES='[{"number":0,"title":"Setup","items":["Item 1","Item 2"]},{"number":1,"title":"Build","items":["Item 3","Item 4"]}]' skill checklist-html