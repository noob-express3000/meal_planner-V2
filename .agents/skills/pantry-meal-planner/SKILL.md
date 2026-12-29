---
name: pantry-meal-planner
description: Pantry-aware meal planning, normalized ingredient subtraction, whole-package cost shopping lists, and WebMCP workflows. Manage recipes, dated weekly meal plans (breakfast/lunch/dinner), pantry stock, planning profiles, recipe sources, and package-size store quote comparisons via the live browser WebMCP tools or a zero-dependency headless Node CLI fallback.
---

# Pantry Meal Planner

Dual-mode skill for exact, deterministic meal planning, serving scaling, normalized ingredient/unit pantry subtraction, and whole-package grocery cost comparisons.

## Mode Routing (Always Choose First)

1. **Mode A — WebMCP Browser:** If the live Meal Planner web app exposes `document.modelContext` tools (25 registered tools), call those tools directly. Read [references/webmcp-tools.md](references/webmcp-tools.md) for exact names, parameters, and output shapes.
2. **Mode B — Headless / CLI / IDE Fallback:** If `document.modelContext` is unavailable, run `node scripts/planner.mjs <subcommand> --file <path>` against a local JSON workspace (default `./workspace.json`). Never stop or bail out just because `document.modelContext` or browser storage is missing.

To seed a new Mode B workspace from the synthetic sample fixture:

```bash
node scripts/planner.mjs init --file ./workspace.json --from assets/sample-workspace.json
```

Run `node scripts/planner.mjs --help` for every subcommand and flag.

## Anti-Hallucination Rule

Never estimate, mentally scale, subtract pantry stock, convert cooking units, or round package counts/costs in prose. Always execute the Mode A WebMCP tool or the Mode B `scripts/planner.mjs` subcommand and report the returned JSON values verbatim.

Important calculation rules (see [references/workspace-schema.md](references/workspace-schema.md) for full details):
- **Pantry subtraction** matches strictly on normalized `name|unit` (case/whitespace insensitive) with **no** unit conversion (e.g., `kg` in pantry does not subtract from `g` needed).
- **Package pricing** converts compatible `mass`, `volume` (`cup=240 ml`, `tbsp=15 ml`, `tsp=5 ml`), and `count` (`dozen=12`) units, rounds up to whole purchasable packages, excludes expired quotes, and prioritizes `preferredStores` when matching quotes exist.
- **Currency** must be explicitly set (not `XXX`) before saving quotes; changing currency clears saved quotes.
- **Profile constraints** (`allergies`, `dietaryRestrictions`, `dislikes`, `budget`, `equipment`, `maxCookMinutes`) guide your recommendations—the tool stores them but does not automatically enforce allergy safety.

## Core Workflows (Mode B Examples)

### 1. Read context before planning

```bash
node scripts/planner.mjs get_preferences --file ./workspace.json
node scripts/planner.mjs meal_context --file ./workspace.json --start-date 2026-12-28 --end-date 2027-01-03
```

### 2. Add or update a recipe

```bash
node scripts/planner.mjs save_recipe --file ./workspace.json --input '{
  "name": "Lentil Tomato Stew",
  "servings": 2,
  "prep_minutes": 10,
  "cook_minutes": 25,
  "tags": ["vegetarian", "meal-prep"],
  "ingredients": [
    { "name": "Red lentils", "quantity": 180, "unit": "g" },
    { "name": "Canned tomatoes", "quantity": 400, "unit": "g" },
    { "name": "Salt", "quantity": null, "unit": "" }
  ],
  "instructions": [
    "Rinse lentils thoroughly.",
    "Simmer lentils and tomatoes until tender.",
    "Season with salt to taste."
  ]
}'
```

### 3. Plan a week atomically

Use `plan_meals` so the whole batch validates before any slot is written:

```bash
node scripts/planner.mjs plan_meals --file ./workspace.json --input '{
  "meals": [
    { "date": "2026-12-28", "meal_type": "dinner", "recipe_id": "recipe-chickpea-bowl", "servings": 4 },
    { "date": "2026-12-29", "meal_type": "dinner", "recipe_id": "recipe-bean-tacos", "servings": 2 }
  ]
}'
```

### 4. Update pantry stock

Set `quantity` to `0` to remove an item:

```bash
node scripts/planner.mjs set_pantry_item --file ./workspace.json --name "Rice" --quantity 250 --unit "g"
node scripts/planner.mjs set_pantry_item --file ./workspace.json --name "Lemon" --quantity 0 --unit ""
```

### 5. Build a pantry-aware, package-cost shopping list

```bash
# Unpriced shopping list with pantry subtraction
node scripts/planner.mjs build_shopping_list --file ./workspace.json --start-date 2026-12-28 --end-date 2027-01-03

# Set currency and save store quotes (optional)
node scripts/planner.mjs set_shopping_currency --file ./workspace.json --currency USD
node scripts/planner.mjs save_price_quotes --file ./workspace.json --input '{
  "quotes": [
    {
      "ingredient": "Rice",
      "package_quantity": 1,
      "package_unit": "kg",
      "price": 3.5,
      "store": "Corner Market",
      "location": "Sample City",
      "promotion": "",
      "valid_until": "",
      "source_url": ""
    }
  ]
}'

# Whole-package cost comparison (omit --as-of to use today)
node scripts/planner.mjs priced_shopping_list --file ./workspace.json --start-date 2026-12-28 --end-date 2027-01-03 --as-of 2026-12-29
```

### 6. Save supporting sources & export core data

```bash
node scripts/planner.mjs save_source --file ./workspace.json --input '{
  "title": "Chickpea Bowl Notes",
  "url": "https://example.test/chickpea-bowl",
  "type": "article",
  "recipe_id": "recipe-chickpea-bowl"
}'
node scripts/planner.mjs export_meal_data --file ./workspace.json
```

## Optional Final Step: Dish Images

If the host platform provides built-in image-generation tools (such as Agensi Tools requiring no user API key), you may offer to generate dish thumbnails for selected planned recipes after the meal plan and shopping list are finalized.

- Do **not** hardcode tool prices or assume generation is free.
- **Always** ask the user for explicit confirmation before triggering paid image-generation calls for multiple recipes (list which recipes will be generated and confirm count first).
- Never require image generation to complete meal planning or shopping-list tasks.

## References

- [references/webmcp-tools.md](references/webmcp-tools.md) — Exact index of all 25 Mode A WebMCP tools.
- [references/workspace-schema.md](references/workspace-schema.md) — Workspace JSON structure, validation, normalization, and pricing formulas.
- [assets/sample-workspace.json](assets/sample-workspace.json) — Synthetic fixture for testing without personal data.
