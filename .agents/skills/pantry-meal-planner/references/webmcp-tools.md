# WebMCP Tools Index (25 Tools)

All 25 tools are registered once via `globalThis.registerMealTool()` in `webmcp-status.js`, wrapping `document.modelContext.registerTool()`. Every tool returns MCP text content containing JSON:

- Success: `{ "ok": true, "message": "...", "data": ... }`
- Error: `{ "ok": false, "error": "..." }` with `isError: true`

## Context & Profile (3)

| Tool | Source | Purpose | Inputs (`*` = required) | Output `data` |
| --- | --- | --- | --- | --- |
| `meal_context` | `app.js` | Load recipe summaries, pantry, meal plan, and calculated shopping list for a date range in one call. | `start_date*` (`YYYY-MM-DD`), `end_date*` (`YYYY-MM-DD`) | `{ period, recipes[], pantry[], mealPlan[], shoppingList[] }` |
| `get_preferences` | `preferences.js` | Read the persistent planning profile. | none | `{ version, householdSize, dietaryRestrictions[], allergies[], dislikes[], budget: { amount, currency }, equipment[], maxCookMinutes, goals[], updatedAt }` |
| `set_preferences` | `preferences.js` | Partially update persistent planning constraints. Only supplied keys change. | `household_size` (`integer\|null`, ≥1), `dietary_restrictions` (`string[]`), `allergies` (`string[]`), `dislikes` (`string[]`), `budget_amount` (`number\|null`, ≥0), `budget_currency` (ISO 4217 `string`), `equipment` (`string[]`), `max_cook_minutes` (`number\|null`, ≥0), `goals` (`string[]`) | Updated preferences object |

## Recipes & Meal Planning (8)

| Tool | Source | Purpose | Inputs (`*` = required) | Output `data` |
| --- | --- | --- | --- | --- |
| `list_recipes` | `app.js` | Search saved recipes by text (name, tags, ingredient names), required tags, and max total minutes. | `query` (`string`), `tags` (`string[]`), `max_total_minutes` (`number\|null`, ≥0) | Array of recipe objects |
| `get_recipe` | `app.js` | Fetch one recipe and optionally scale numeric ingredient quantities to target servings. | `recipe_id*` (`string`), `servings` (`number\|null`, >0) | Recipe object with scaled `servings` and `ingredients` |
| `save_recipe` | `app.js` | Create or update a recipe (pass `id` only to update). | `id` (`string`), `name*` (`string`), `servings*` (`number`, ≥0.01), `prep_minutes` (`number`, ≥0), `cook_minutes` (`number`, ≥0), `tags` (`string[]`), `ingredients*` (`{ name*, quantity*, unit* }[]`, min 1; `quantity` is `number\|null`), `instructions*` (`string[]`, min 1) | Saved recipe object |
| `delete_recipe` | `app.js` | Delete a recipe and remove all planned meals referencing it. | `recipe_id*` (`string`) | `{ deletedRecipeId, removedFromMealPlan: true }` |
| `get_meal_plan` | `app.js` | Read planned meals in a date range, sorted by date then `breakfast`/`lunch`/`dinner`. | `start_date*` (`YYYY-MM-DD`), `end_date*` (`YYYY-MM-DD`) | Array of enriched meal objects `{ id, date, mealType, recipeId, servings, updatedAt, recipe }` |
| `plan_meal` | `app.js` | Create or replace one date + meal slot. | `date*` (`YYYY-MM-DD`), `meal_type*` (`breakfast\|lunch\|dinner`), `recipe_id*` (`string`), `servings*` (`number`, ≥0.01) | Enriched meal object |
| `plan_meals` | `app.js` | Atomically validate and replace multiple meal slots in one update. Rejects duplicate slots or missing recipes before mutating state. | `meals*` (`{ date*, meal_type*, recipe_id*, servings* }[]`, min 1) | Array of enriched meal objects spanning the planned date range |
| `remove_meal` | `app.js` | Remove one meal slot while preserving all other history. | `date*` (`YYYY-MM-DD`), `meal_type*` (`breakfast\|lunch\|dinner`) | `{ removed, date, meal_type }` |

## Pantry & Shopping (9)

| Tool | Source | Purpose | Inputs (`*` = required) | Output `data` |
| --- | --- | --- | --- | --- |
| `list_pantry` | `app.js` | Read pantry inventory sorted by ingredient name. | none | Array of `{ key, name, quantity, unit, updatedAt }` |
| `set_pantry_item` | `app.js` | Create/replace a pantry item keyed by normalized `name\|unit`. Quantity `0` removes it. | `name*` (`string`), `quantity*` (`number`, ≥0), `unit*` (`string`) | Item object, or `{ removed, name, unit }` when `quantity === 0` |
| `build_shopping_list` | `app.js` | Calculate scaled, combined shopping needs for a date range, optionally subtracting matching pantry stock (no unit conversion). | `start_date*` (`YYYY-MM-DD`), `end_date*` (`YYYY-MM-DD`), `subtract_pantry` (`boolean`, default `true`) | Array of `{ name, unit, requiredQuantity, pantryQuantityUsed, buyQuantity, recipes[] }` |
| `shopping_price_context` | `shopping-pricing.js` | Read saved shopping location, preferred stores, currency, current-week shopping list with estimates, and active unexpired quotes. | none | `{ location, preferredStores[], currency, period, shoppingList[], savedQuotes[] }` |
| `set_shopping_profile` | `shopping-pricing.js` | Set location, preferred stores, and ISO 4217 currency (`XXX` allowed when unset). Changing currency clears saved quotes. | `location*` (`string`), `preferred_stores*` (`string[]`), `currency*` (3-letter ISO 4217 `string`) | `{ location, preferredStores[], currency }` |
| `set_shopping_currency` | `shopping-localization.js` | Set a real 3-letter ISO 4217 shopping currency (rejects `XXX`). Changing currency clears saved quotes. | `currency*` (`string`, `^[A-Z]{3}$`, not `XXX`) | `{ location, preferredStores[], currency }` |
| `save_price_quotes` | `shopping-pricing.js` | Atomically validate and save package quotes, deduplicating by ingredient/store/size/unit/location and pruning expired quotes. Requires currency ≠ `XXX`. | `quotes*` (`{ ingredient*, package_quantity* (>0), package_unit*, price* (≥0), store*, location*, promotion*, valid_until*, source_url* }[]`, min 1) | Priced shopping list object |
| `priced_shopping_list` | `shopping-pricing.js` | Return the current week's shopping list with whole-package cost estimates, store/promotion details, coverage, and basket total. | none | `{ period, location, preferredStores[], currency, total, pricedCount, itemCount, complete, items[] }` |
| `clear_price_quotes` | `shopping-pricing.js` | Clear all saved price quotes without altering recipes, pantry, meal plan, or location. | none | `{ removed }` |

## Data Portability (2)

| Tool | Source | Purpose | Inputs (`*` = required) | Output `data` |
| --- | --- | --- | --- | --- |
| `export_meal_data` | `app.js` | Export core meal state (`version`, `recipes`, `plans`, `pantry`, `createdAt`, `updatedAt`). Does not include Profile, Sources, or Pricing. | none | Core snapshot object |
| `import_meal_data` | `import-data.js` | Validate and replace core state from a version 1 snapshot. Does not alter Profile, Sources, or Pricing. | `data*` (`{ version: 1, recipes[], plans[], pantry[], createdAt?, updatedAt? }`) | `{ imported: true, recipes, plannedMeals, pantryItems, updatedAt }` |

## Sources (3)

| Tool | Source | Purpose | Inputs (`*` = required) | Output `data` |
| --- | --- | --- | --- | --- |
| `list_sources` | `sources.js` | Read saved videos, articles, and references, optionally filtered by type or linked recipe. | `type` (`""\|video\|article\|reference`), `recipe_id` (`string`) | Array of source objects |
| `save_source` | `sources.js` | Create or update a source record (pass `id` only to update). Rejects non-HTTP(S) URLs and URLs with credentials. | `id` (`string`), `title*` (`string`), `url*` (`http/https` URL), `type*` (`video\|article\|reference`), `provider` (`string`), `note` (`string`), `recipe_id` (`string`) | Saved source object |
| `delete_source` | `sources.js` | Remove one saved source without affecting recipes, pantry, or meal plans. | `source_id*` (`string`) | `{ deletedSourceId }` |
