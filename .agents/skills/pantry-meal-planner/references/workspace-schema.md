# Workspace Schema & Calculation Rules

## Browser Storage vs. Mode B Workspace JSON

In the browser app (Mode A), state spans four `localStorage` keys:

| Key | Contents |
| --- | --- |
| `meal-planner.webmcp.v1` | Core `version`, `recipes`, `plans`, `pantry`, `createdAt`, `updatedAt` |
| `meal-planner.preferences.v1` | Planning profile (`preferences`) |
| `meal-planner.sources.v1` | Source references (`sources`) |
| `meal-planner.shopping-pricing.v1` | Shopping profile and package quotes (`pricing`) |

In Mode B (`scripts/planner.mjs`), all four stores live in one JSON file (default `./workspace.json`). A raw core snapshot exported by `export_meal_data` is also accepted; missing `preferences`, `sources`, and `pricing` sections default to fresh empty objects.

```json
{
  "version": 1,
  "recipes": [],
  "plans": [],
  "pantry": [],
  "preferences": {
    "version": 1,
    "householdSize": null,
    "dietaryRestrictions": [],
    "allergies": [],
    "dislikes": [],
    "budget": { "amount": null, "currency": "" },
    "equipment": [],
    "maxCookMinutes": null,
    "goals": [],
    "updatedAt": null
  },
  "sources": { "version": 1, "sources": [] },
  "pricing": {
    "location": "",
    "preferredStores": [],
    "currency": "XXX",
    "quotes": [],
    "updatedAt": null
  },
  "createdAt": "ISO-8601 string",
  "updatedAt": "ISO-8601 string"
}
```

## Record Schemas

### Recipe (`recipes[]`)

- `id` (`string`, unique)
- `name` (`string`, non-empty)
- `servings` (`number`, > 0)
- `prepMinutes` (`number`, ≥ 0)
- `cookMinutes` (`number`, ≥ 0)
- `tags` (`string[]`, deduplicated trimmed strings)
- `ingredients` (`array`, min 1): `{ name: string, quantity: number | null, unit: string }` (`quantity >= 0` or `null` for unquantified / "to taste")
- `instructions` (`string[]`, min 1 non-empty string)
- `createdAt`, `updatedAt` (`ISO-8601 string`)

### Meal Plan Entry (`plans[]`)

- `id` (`string`, unique)
- `date` (`YYYY-MM-DD`, valid calendar date)
- `mealType` (`"breakfast" | "lunch" | "dinner"`; `(date, mealType)` slots are unique)
- `recipeId` (`string`, must reference an existing recipe)
- `servings` (`number`, > 0)
- `updatedAt` (`ISO-8601 string`)

### Pantry Item (`pantry[]`)

- `key` (`string`, unique normalized `${normalizeKey(name)}|${normalizeKey(unit)}`)
- `name` (`string`, non-empty)
- `quantity` (`number`, ≥ 0; setting `0` removes the item)
- `unit` (`string`, may be empty `""`)
- `updatedAt` (`ISO-8601 string`)

### Source (`sources.sources[]`)

- `id` (`string`, unique)
- `title` (`string`, non-empty)
- `url` (`string`, valid `http:` or `https:` URL with no embedded username/password)
- `type` (`"video" | "article" | "reference"`)
- `provider` (`string`, defaults to `YouTube`, `Vimeo`, or hostname without `www.`)
- `note` (`string`)
- `recipeId` (`string`, empty `""` or existing recipe ID)
- `createdAt`, `updatedAt` (`ISO-8601 string`)

### Price Quote (`pricing.quotes[]`)

- `id` (`string`)
- `ingredient` (`string`, non-empty)
- `packageQuantity` (`number`, > 0)
- `packageUnit` (`string`, may be empty `""`)
- `price` (`number`, ≥ 0, rounded to 2 decimal places)
- `store` (`string`, non-empty)
- `location` (`string`, defaults to `pricing.location`)
- `promotion` (`string`, optional note; `price` must already reflect the effective single-package price)
- `validUntil` (`YYYY-MM-DD` or `""`)
- `sourceUrl` (`http:`/`https:` URL without credentials, or `""`)
- `updatedAt` (`ISO-8601 string`)

## Exact Normalization & Calculation Rules

### Text & Key Normalization

- `normalizeText(v)`: `String(v ?? "").trim()`
- `normalizeKey(v)`: `normalizeText(v).toLocaleLowerCase().replace(/\s+/g, " ")`
- Ingredient/pantry key: `${normalizeKey(name)}|${normalizeKey(unit)}`
- Case and repeated whitespace are ignored. Synonyms are **not** merged.

### Serving Scaling & Rounding

- `roundQuantity(v)`: `Math.round((v + Number.EPSILON) * 100) / 100`
- `roundMoney(v)`: `Math.round((Number(v) + Number.EPSILON) * 100) / 100`
- Scale factor: `targetServings / recipe.servings`.
- Unquantified ingredients (`quantity === null`) stay `null`.

### Shopping List & Pantry Subtraction

1. Select planned meals with `start_date <= meal.date <= end_date`.
2. For each ingredient, scale numeric quantity by `meal.servings / recipe.servings` and sum under `${normalizeKey(name)}|${normalizeKey(unit)}`.
3. **No unit conversion** occurs during pantry subtraction (e.g., `1 kg` in pantry does **not** subtract from `400 g` required).
4. If `subtract_pantry` is `true`, look up the exact normalized pantry key:
   - `requiredQuantity = roundQuantity(sum)`
   - `pantryQuantityUsed = roundQuantity(Math.min(sum, have))`
   - `buyQuantity = Math.max(0, roundQuantity(sum - have))`
5. Omit items with `buyQuantity === 0`. Keep unquantified items (`buyQuantity: null`).
6. Calculating a shopping list never mutates pantry stock.

### Package-Cost Quote Matching & Rounding

Pricing compares **whole purchasable packages**, never fractional ingredient cost.

Supported unit conversion dimensions (pricing **only**):

| Dimension | Units (base factor) |
| --- | --- |
| `mass` | `mg` (`0.001`), `g`/`gram`/`grams` (`1`), `kg`/`kilogram`/`kilograms` (`1000`) |
| `volume` | `ml` (`1`), `tsp`/`teaspoon`/`teaspoons` (`5`), `tbsp`/`tablespoon`/`tablespoons` (`15`), `cup`/`cups` (`240`), `l`/`litre`/`litres`/`liter`/`liters` (`1000`) |
| `count` | `""`/`item`/`items`/`each`/`piece`/`pieces`/`unit`/`units` (`1`), `dozen` (`12`) |
| other | `raw:<normalized>` (`1`, matches only identical normalized unit) |

Quote selection for each shopping item with numeric `buyQuantity`:

1. Match `normalizeKey(quote.ingredient) === normalizeKey(item.name)`.
2. Exclude expired quotes (`quote.validUntil && quote.validUntil < todayKey`).
3. Match location: passes if either `pricing.location` or `quote.location` is empty, otherwise requires equal `normalizeKey`.
4. If `pricing.preferredStores` is non-empty and at least one candidate matches a preferred store (case-insensitive), restrict candidates to preferred stores; otherwise keep all candidates.
5. Require identical unit dimension between `item.unit` and `quote.packageUnit`.
6. Compute whole packages:
   - `packages = Math.max(1, Math.ceil((buyQuantity * itemFactor - Number.EPSILON) / (packageQuantity * packFactor)))`
   - `cost = roundMoney(packages * quote.price)`
7. Choose the quote with lowest `cost`, breaking ties by lowest single-package `price`.
8. Quote deduplication key on save: `${key(ingredient)}|${key(store)}|${packageQuantity}|${key(packageUnit)}|${key(location)}`. Changing `currency` clears all saved quotes.
