#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const MEAL_TYPES = ["breakfast", "lunch", "dinner"];
const SOURCE_TYPES = ["video", "article", "reference"];
const UNKNOWN_CURRENCY = "XXX";
const DEFAULT_FILE = "./workspace.json";

const UNIT_CONVERSIONS = {
  mg: { dimension: "mass", factor: 0.001 },
  g: { dimension: "mass", factor: 1 },
  gram: { dimension: "mass", factor: 1 },
  grams: { dimension: "mass", factor: 1 },
  kg: { dimension: "mass", factor: 1000 },
  kilogram: { dimension: "mass", factor: 1000 },
  kilograms: { dimension: "mass", factor: 1000 },
  ml: { dimension: "volume", factor: 1 },
  l: { dimension: "volume", factor: 1000 },
  litre: { dimension: "volume", factor: 1000 },
  litres: { dimension: "volume", factor: 1000 },
  liter: { dimension: "volume", factor: 1000 },
  liters: { dimension: "volume", factor: 1000 },
  tsp: { dimension: "volume", factor: 5 },
  teaspoon: { dimension: "volume", factor: 5 },
  teaspoons: { dimension: "volume", factor: 5 },
  tbsp: { dimension: "volume", factor: 15 },
  tablespoon: { dimension: "volume", factor: 15 },
  tablespoons: { dimension: "volume", factor: 15 },
  cup: { dimension: "volume", factor: 240 },
  cups: { dimension: "volume", factor: 240 },
  item: { dimension: "count", factor: 1 },
  items: { dimension: "count", factor: 1 },
  each: { dimension: "count", factor: 1 },
  piece: { dimension: "count", factor: 1 },
  pieces: { dimension: "count", factor: 1 },
  unit: { dimension: "count", factor: 1 },
  units: { dimension: "count", factor: 1 },
  dozen: { dimension: "count", factor: 12 }
};

const clone = (value) => JSON.parse(JSON.stringify(value));
const normalizeText = (value) => String(value ?? "").trim();
const normalizeKey = (value) => normalizeText(value).toLocaleLowerCase().replace(/\s+/g, " ");
const roundQuantity = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
const roundMoney = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

function numberOrNull(value) {
  if (value === "" || value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function prefNumberOrNull(value, minimum = 0) {
  if (value === "" || value === null || value === undefined) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < minimum) {
    throw new Error(`Value must be ${minimum} or greater.`);
  }
  return parsed;
}

function requireText(value, label) {
  const text = normalizeText(value);
  if (!text) throw new Error(`${label} is required.`);
  return text;
}

function assertObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
}

function assertString(value, label, allowEmpty = false) {
  if (typeof value !== "string" || (!allowEmpty && !value.trim())) {
    throw new Error(`${label} must be a ${allowEmpty ? "string" : "non-empty string"}.`);
  }
  return value.trim();
}

function assertNumber(value, label, minimum = 0, allowNull = false) {
  if (allowNull && value === null) return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < minimum) {
    throw new Error(`${label} must be ${minimum > 0 ? `at least ${minimum}` : "zero or greater"}.`);
  }
  return number;
}

function stringList(value) {
  if (Array.isArray(value)) {
    return [...new Set(value.map((item) => String(item ?? "").trim()).filter(Boolean))];
  }
  return [...new Set(String(value ?? "").split(/[\n,]/).map((item) => item.trim()).filter(Boolean))];
}

function mondayOf(value) {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  const day = date.getDay();
  const offset = day === 0 ? -6 : 1 - day;
  date.setDate(date.getDate() + offset);
  return date;
}

function addDays(value, days) {
  const date = new Date(value);
  date.setDate(date.getDate() + days);
  return date;
}

function dateKey(value) {
  const date = new Date(value);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseDateKey(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("Date must use YYYY-MM-DD.");
  }
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(0, 0, 0, 0);
  if (dateKey(date) !== value) throw new Error("Date must be a valid calendar date.");
  return date;
}

function defaultWeekRange(asOfDate = null) {
  const anchor = asOfDate ? parseDateKey(asOfDate) : new Date();
  const start = mondayOf(anchor);
  return { start_date: dateKey(start), end_date: dateKey(addDays(start, 6)) };
}

function resolvePeriod(input = {}) {
  const asOf = input.as_of ? (parseDateKey(input.as_of), input.as_of) : null;
  if (input.start_date || input.end_date) {
    const start_date = input.start_date;
    const end_date = input.end_date;
    parseDateKey(start_date);
    parseDateKey(end_date);
    if (start_date > end_date) throw new Error("start_date must be before or equal to end_date.");
    return { start_date, end_date, as_of: asOf };
  }
  return { ...defaultWeekRange(asOf), as_of: asOf };
}

function freshPreferences() {
  return {
    version: 1,
    householdSize: null,
    dietaryRestrictions: [],
    allergies: [],
    dislikes: [],
    budget: { amount: null, currency: "" },
    equipment: [],
    maxCookMinutes: null,
    goals: [],
    updatedAt: null
  };
}

function freshSources() {
  return { version: 1, sources: [] };
}

function freshPricing() {
  return {
    location: "",
    preferredStores: [],
    currency: UNKNOWN_CURRENCY,
    quotes: [],
    updatedAt: null
  };
}

function freshWorkspace() {
  const now = new Date().toISOString();
  return {
    version: 1,
    recipes: [],
    plans: [],
    pantry: [],
    preferences: freshPreferences(),
    sources: freshSources(),
    pricing: freshPricing(),
    createdAt: now,
    updatedAt: now
  };
}

function normalizeUrl(value, label = "Source URL") {
  const raw = requireText(value, label);
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Enter a valid ${label}.`);
  }
  if (url.username || url.password) {
    throw new Error(`${label} must not contain credentials.`);
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error(`${label} must use http or https.`);
  }
  return url.toString();
}

function inferProvider(url) {
  const host = new URL(url).hostname.replace(/^www\./, "");
  if (host === "youtu.be" || host === "youtube.com" || host.endsWith(".youtube.com")) return "YouTube";
  if (host === "vimeo.com" || host.endsWith(".vimeo.com")) return "Vimeo";
  return host;
}

function inferSourceType(url, requestedType) {
  if (SOURCE_TYPES.includes(requestedType)) return requestedType;
  const parsed = new URL(url);
  if (/^(?:youtu\.be|(?:[a-z0-9-]+\.)*(?:youtube\.com|vimeo\.com))$/i.test(parsed.hostname.replace(/^www\./, ""))) {
    return "video";
  }
  if (/\.(mp4|webm|ogg)(?:$|\?)/i.test(parsed.pathname + parsed.search)) return "video";
  return "article";
}

function validateCoreData(input, { preserveUpdatedAt = false } = {}) {
  assertObject(input, "Import data");
  if (input.version !== 1) throw new Error("Unsupported meal data version. Expected version 1.");
  if (!Array.isArray(input.recipes) || !Array.isArray(input.plans) || !Array.isArray(input.pantry)) {
    throw new Error("Import data must contain recipes, plans and pantry arrays.");
  }

  const recipeIds = new Set();
  const recipes = input.recipes.map((recipe, index) => {
    assertObject(recipe, `Recipe ${index + 1}`);
    const id = assertString(recipe.id, `Recipe ${index + 1} id`);
    if (recipeIds.has(id)) throw new Error(`Duplicate recipe id: ${id}`);
    recipeIds.add(id);

    if (!Array.isArray(recipe.ingredients) || !recipe.ingredients.length) {
      throw new Error(`Recipe ${index + 1} must contain ingredients.`);
    }
    if (!Array.isArray(recipe.instructions) || !recipe.instructions.length) {
      throw new Error(`Recipe ${index + 1} must contain instructions.`);
    }
    if (!Array.isArray(recipe.tags)) {
      throw new Error(`Recipe ${index + 1} tags must be an array.`);
    }

    return {
      id,
      name: assertString(recipe.name, `Recipe ${index + 1} name`),
      servings: assertNumber(recipe.servings, `Recipe ${index + 1} servings`, Number.EPSILON),
      prepMinutes: assertNumber(recipe.prepMinutes ?? 0, `Recipe ${index + 1} prep minutes`),
      cookMinutes: assertNumber(recipe.cookMinutes ?? 0, `Recipe ${index + 1} cook minutes`),
      tags: [...new Set(recipe.tags.map((tag, tagIndex) => assertString(tag, `Recipe ${index + 1} tag ${tagIndex + 1}`)))],
      ingredients: recipe.ingredients.map((ingredient, ingredientIndex) => {
        assertObject(ingredient, `Recipe ${index + 1} ingredient ${ingredientIndex + 1}`);
        return {
          name: assertString(ingredient.name, `Recipe ${index + 1} ingredient ${ingredientIndex + 1} name`),
          quantity: assertNumber(ingredient.quantity, `Recipe ${index + 1} ingredient ${ingredientIndex + 1} quantity`, 0, true),
          unit: assertString(ingredient.unit ?? "", `Recipe ${index + 1} ingredient ${ingredientIndex + 1} unit`, true)
        };
      }),
      instructions: recipe.instructions.map((step, stepIndex) => assertString(step, `Recipe ${index + 1} instruction ${stepIndex + 1}`)),
      createdAt: typeof recipe.createdAt === "string" ? recipe.createdAt : new Date().toISOString(),
      updatedAt: typeof recipe.updatedAt === "string" ? recipe.updatedAt : new Date().toISOString()
    };
  });

  const planIds = new Set();
  const slots = new Set();
  const plans = input.plans.map((meal, index) => {
    assertObject(meal, `Meal plan entry ${index + 1}`);
    const id = assertString(meal.id, `Meal plan entry ${index + 1} id`);
    if (planIds.has(id)) throw new Error(`Duplicate meal plan id: ${id}`);
    planIds.add(id);

    const date = assertString(meal.date, `Meal plan entry ${index + 1} date`);
    parseDateKey(date);
    const mealType = assertString(meal.mealType, `Meal plan entry ${index + 1} meal type`);
    if (!MEAL_TYPES.includes(mealType)) throw new Error(`Invalid meal type in meal plan entry ${index + 1}.`);
    const recipeId = assertString(meal.recipeId, `Meal plan entry ${index + 1} recipe id`);
    if (!recipeIds.has(recipeId)) throw new Error(`Meal plan entry ${index + 1} references a missing recipe.`);

    const slot = `${date}:${mealType}`;
    if (slots.has(slot)) throw new Error(`Duplicate meal slot: ${slot}`);
    slots.add(slot);

    return {
      id,
      date,
      mealType,
      recipeId,
      servings: assertNumber(meal.servings, `Meal plan entry ${index + 1} servings`, Number.EPSILON),
      updatedAt: typeof meal.updatedAt === "string" ? meal.updatedAt : new Date().toISOString()
    };
  });

  const pantryKeys = new Set();
  const pantry = input.pantry.map((item, index) => {
    assertObject(item, `Pantry item ${index + 1}`);
    const name = assertString(item.name, `Pantry item ${index + 1} name`);
    const unit = assertString(item.unit ?? "", `Pantry item ${index + 1} unit`, true);
    const normalizedKey = `${normalizeKey(name)}|${normalizeKey(unit)}`;
    if (pantryKeys.has(normalizedKey)) throw new Error(`Duplicate pantry item: ${name} ${unit}`.trim());
    pantryKeys.add(normalizedKey);
    return {
      key: normalizedKey,
      name,
      quantity: assertNumber(item.quantity, `Pantry item ${index + 1} quantity`),
      unit,
      updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : new Date().toISOString()
    };
  });

  return {
    version: 1,
    recipes,
    plans,
    pantry,
    createdAt: typeof input.createdAt === "string" ? input.createdAt : new Date().toISOString(),
    updatedAt: preserveUpdatedAt && typeof input.updatedAt === "string" ? input.updatedAt : new Date().toISOString()
  };
}

function validatePreferences(parsed) {
  if (!parsed) return freshPreferences();
  assertObject(parsed, "Preferences");
  if (parsed.version !== 1) throw new Error("Invalid profile data");
  const currency = String(parsed.budget?.currency ?? "").trim().toUpperCase();
  if (currency && !/^[A-Z]{3}$/.test(currency)) throw new Error("Invalid currency");
  const householdSize = prefNumberOrNull(parsed.householdSize, 1);
  if (householdSize !== null && !Number.isInteger(householdSize)) {
    throw new Error("Invalid household size");
  }
  return {
    ...freshPreferences(),
    ...parsed,
    householdSize,
    maxCookMinutes: prefNumberOrNull(parsed.maxCookMinutes, 0),
    dietaryRestrictions: stringList(parsed.dietaryRestrictions),
    allergies: stringList(parsed.allergies),
    dislikes: stringList(parsed.dislikes),
    equipment: stringList(parsed.equipment),
    goals: stringList(parsed.goals),
    budget: {
      amount: prefNumberOrNull(parsed.budget?.amount, 0),
      currency
    }
  };
}

function validateSources(parsed) {
  if (!parsed) return freshSources();
  assertObject(parsed, "Sources");
  if (parsed.version !== 1 || !Array.isArray(parsed.sources)) {
    throw new Error("Invalid source data");
  }
  const ids = new Set();
  const sources = parsed.sources.map((source) => {
    if (!source || !SOURCE_TYPES.includes(source.type) || !source.id || ids.has(source.id)) {
      throw new Error("Invalid source data");
    }
    ids.add(source.id);
    return {
      ...source,
      title: requireText(source.title, "Source title"),
      url: normalizeUrl(source.url)
    };
  });
  return { version: 1, sources };
}

function validatePricing(parsed) {
  if (!parsed) return freshPricing();
  assertObject(parsed, "Pricing");
  if (!Array.isArray(parsed.quotes) || !Array.isArray(parsed.preferredStores)) {
    throw new Error("Invalid pricing data");
  }
  if (typeof parsed.location !== "string" || !/^[A-Z]{3}$/.test(parsed.currency)) {
    throw new Error("Invalid pricing profile");
  }
  for (const quote of parsed.quotes) {
    if (
      !quote ||
      typeof quote.ingredient !== "string" ||
      !quote.ingredient.trim() ||
      typeof quote.store !== "string" ||
      !Number.isFinite(quote.price) ||
      quote.price < 0 ||
      !Number.isFinite(quote.packageQuantity) ||
      quote.packageQuantity <= 0
    ) {
      throw new Error("Invalid price quote");
    }
    if (quote.validUntil) parseDateKey(quote.validUntil);
  }
  return {
    ...freshPricing(),
    ...parsed,
    preferredStores: parsed.preferredStores.map(normalizeText).filter(Boolean),
    quotes: clone(parsed.quotes)
  };
}

function validateWorkspace(raw) {
  const core = validateCoreData(raw, { preserveUpdatedAt: true });
  return {
    ...core,
    preferences: validatePreferences(raw.preferences ?? null),
    sources: validateSources(raw.sources ?? null),
    pricing: validatePricing(raw.pricing ?? null)
  };
}

function loadWorkspace(filePath) {
  const resolved = path.resolve(filePath);
  if (!existsSync(resolved)) return freshWorkspace();
  const content = readFileSync(resolved, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error(`Workspace file is not valid JSON: ${filePath}`);
  }
  return validateWorkspace(parsed);
}

function writeWorkspaceAtomic(filePath, workspace) {
  const resolved = path.resolve(filePath);
  const dir = path.dirname(resolved);
  mkdirSync(dir, { recursive: true });
  const tempPath = `${resolved}.tmp-${process.pid}-${randomUUID()}`;
  const payload = `${JSON.stringify(workspace, null, 2)}\n`;
  try {
    writeFileSync(tempPath, payload, "utf8");
    renameSync(tempPath, resolved);
  } catch (error) {
    if (existsSync(tempPath)) {
      rmSync(tempPath, { force: true });
    }
    throw error;
  }
}

function coreSnapshot(workspace) {
  return clone({
    version: 1,
    recipes: workspace.recipes,
    plans: workspace.plans,
    pantry: workspace.pantry,
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt
  });
}

function cleanIngredient(input) {
  const name = requireText(input?.name, "Ingredient name");
  const raw = input?.quantity;
  const quantity = numberOrNull(raw);
  if (raw !== null && raw !== undefined && raw !== "" && quantity === null) {
    throw new Error("Ingredient quantity must be a finite number or blank.");
  }
  if (quantity !== null && quantity < 0) {
    throw new Error(`Ingredient quantity cannot be negative: ${name}`);
  }
  return { name, quantity, unit: normalizeText(input?.unit) };
}

function recipeById(workspace, id) {
  return workspace.recipes.find((recipe) => recipe.id === id) || null;
}

function mealBySlot(workspace, date, mealType) {
  return workspace.plans.find((meal) => meal.date === date && meal.mealType === mealType) || null;
}

function enrichMeal(workspace, meal) {
  const recipe = recipeById(workspace, meal.recipeId);
  return clone({
    ...meal,
    recipe: recipe ? {
      id: recipe.id,
      name: recipe.name,
      baseServings: recipe.servings,
      prepMinutes: recipe.prepMinutes,
      cookMinutes: recipe.cookMinutes,
      tags: recipe.tags
    } : null
  });
}

function listRecipes(workspace, { query = "", tags = [], max_total_minutes = null } = {}) {
  const q = normalizeKey(query);
  const wantedTags = (tags || []).map(normalizeKey).filter(Boolean);
  const maxMinutes = numberOrNull(max_total_minutes);
  return clone(workspace.recipes.filter((recipe) => {
    const haystack = normalizeKey([recipe.name, ...recipe.tags, ...recipe.ingredients.map((item) => item.name)].join(" "));
    const tagSet = new Set(recipe.tags.map(normalizeKey));
    const total = recipe.prepMinutes + recipe.cookMinutes;
    return (!q || haystack.includes(q)) &&
      (!wantedTags.length || wantedTags.every((tag) => tagSet.has(tag))) &&
      (maxMinutes === null || total <= maxMinutes);
  }));
}

function getRecipe(workspace, { recipe_id, servings = null }) {
  const recipe = recipeById(workspace, recipe_id);
  if (!recipe) throw new Error("Recipe not found.");
  const targetServings = servings === null || servings === undefined ? recipe.servings : Number(servings);
  if (!Number.isFinite(targetServings) || targetServings <= 0) {
    throw new Error("Servings must be greater than zero.");
  }
  const factor = targetServings / recipe.servings;
  return clone({
    ...recipe,
    servings: targetServings,
    ingredients: recipe.ingredients.map((item) => ({
      ...item,
      quantity: item.quantity === null ? null : roundQuantity(item.quantity * factor)
    }))
  });
}

function saveRecipe(workspace, input) {
  const name = requireText(input.name, "Recipe name");
  const servings = Number(input.servings);
  if (!Number.isFinite(servings) || servings <= 0) throw new Error("Servings must be greater than zero.");
  if (!Array.isArray(input.ingredients) || input.ingredients.length === 0) {
    throw new Error("At least one ingredient is required.");
  }
  if (!Array.isArray(input.instructions) || input.instructions.length === 0) {
    throw new Error("At least one instruction is required.");
  }

  const existing = input.id ? recipeById(workspace, input.id) : null;
  if (input.id && !existing) throw new Error("Recipe not found.");
  if (input.tags !== undefined && !Array.isArray(input.tags)) throw new Error("Tags must be an array.");
  const instructions = input.instructions.map(normalizeText).filter(Boolean);
  if (!instructions.length) throw new Error("At least one non-empty instruction is required.");
  const prepMinutes = Number(input.prep_minutes ?? input.prepMinutes ?? 0);
  const cookMinutes = Number(input.cook_minutes ?? input.cookMinutes ?? 0);
  if (![prepMinutes, cookMinutes].every((value) => Number.isFinite(value) && value >= 0)) {
    throw new Error("Cooking times must be finite and non-negative.");
  }

  const now = new Date().toISOString();
  const recipe = {
    id: existing?.id || randomUUID(),
    name,
    servings,
    prepMinutes,
    cookMinutes,
    tags: [...new Set((input.tags || []).map(normalizeText).filter(Boolean))],
    ingredients: input.ingredients.map(cleanIngredient),
    instructions,
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };

  if (existing) {
    workspace.recipes = workspace.recipes.map((item) => (item.id === recipe.id ? recipe : item));
  } else {
    workspace.recipes.push(recipe);
  }
  workspace.updatedAt = now;
  return clone(recipe);
}

function deleteRecipe(workspace, { recipe_id }) {
  const recipe = recipeById(workspace, recipe_id);
  if (!recipe) throw new Error("Recipe not found.");
  workspace.recipes = workspace.recipes.filter((item) => item.id !== recipe_id);
  workspace.plans = workspace.plans.filter((meal) => meal.recipeId !== recipe_id);
  workspace.updatedAt = new Date().toISOString();
  return { deletedRecipeId: recipe_id, removedFromMealPlan: true };
}

function getMealPlan(workspace, { start_date, end_date }) {
  parseDateKey(start_date);
  parseDateKey(end_date);
  if (start_date > end_date) throw new Error("start_date must be before or equal to end_date.");
  return workspace.plans
    .filter((meal) => meal.date >= start_date && meal.date <= end_date)
    .sort((a, b) => a.date.localeCompare(b.date) || MEAL_TYPES.indexOf(a.mealType) - MEAL_TYPES.indexOf(b.mealType))
    .map((meal) => enrichMeal(workspace, meal));
}

function planMeal(workspace, { date, meal_type, recipe_id, servings }) {
  parseDateKey(date);
  if (!MEAL_TYPES.includes(meal_type)) throw new Error(`meal_type must be one of: ${MEAL_TYPES.join(", ")}.`);
  const recipe = recipeById(workspace, recipe_id);
  if (!recipe) throw new Error("Recipe not found.");
  const count = Number(servings ?? recipe.servings);
  if (!Number.isFinite(count) || count <= 0) throw new Error("Servings must be greater than zero.");

  const now = new Date().toISOString();
  const existing = mealBySlot(workspace, date, meal_type);
  const meal = {
    id: existing?.id || randomUUID(),
    date,
    mealType: meal_type,
    recipeId: recipe_id,
    servings: count,
    updatedAt: now
  };
  if (existing) {
    workspace.plans = workspace.plans.map((item) => (item.id === existing.id ? meal : item));
  } else {
    workspace.plans.push(meal);
  }
  workspace.updatedAt = now;
  return enrichMeal(workspace, meal);
}

function planMeals(workspace, { meals }) {
  if (!Array.isArray(meals) || meals.length === 0) throw new Error("meals must contain at least one meal.");
  const seen = new Set();
  const prepared = meals.map((meal) => {
    parseDateKey(meal.date);
    if (!MEAL_TYPES.includes(meal.meal_type)) throw new Error(`Invalid meal type for ${meal.date}.`);
    const recipe = recipeById(workspace, meal.recipe_id);
    if (!recipe) throw new Error(`Recipe not found: ${meal.recipe_id}`);
    const slot = `${meal.date}:${meal.meal_type}`;
    if (seen.has(slot)) throw new Error(`Duplicate meal slot: ${slot}`);
    seen.add(slot);
    const servings = Number(meal.servings ?? recipe.servings);
    if (!Number.isFinite(servings) || servings <= 0) throw new Error(`Invalid servings for ${slot}.`);
    return { ...meal, servings };
  });

  const now = new Date().toISOString();
  for (const meal of prepared) {
    const existing = mealBySlot(workspace, meal.date, meal.meal_type);
    const record = {
      id: existing?.id || randomUUID(),
      date: meal.date,
      mealType: meal.meal_type,
      recipeId: meal.recipe_id,
      servings: meal.servings,
      updatedAt: now
    };
    if (existing) {
      workspace.plans = workspace.plans.map((item) => (item.id === existing.id ? record : item));
    } else {
      workspace.plans.push(record);
    }
  }
  workspace.updatedAt = now;
  const dates = prepared.map((m) => m.date).sort();
  return getMealPlan(workspace, { start_date: dates[0], end_date: dates.at(-1) });
}

function removeMeal(workspace, { date, meal_type }) {
  parseDateKey(date);
  if (!MEAL_TYPES.includes(meal_type)) throw new Error("Invalid meal type.");
  const before = workspace.plans.length;
  workspace.plans = workspace.plans.filter((meal) => !(meal.date === date && meal.mealType === meal_type));
  workspace.updatedAt = new Date().toISOString();
  return { removed: workspace.plans.length < before, date, meal_type };
}

function listPantry(workspace) {
  return clone([...workspace.pantry].sort((a, b) => a.name.localeCompare(b.name)));
}

function setPantryItem(workspace, { name, quantity, unit = "" }) {
  const cleanName = requireText(name, "Ingredient name");
  const cleanUnit = normalizeText(unit);
  const count = Number(quantity);
  if (!Number.isFinite(count) || count < 0) throw new Error("Pantry quantity must be zero or greater.");
  const key = `${normalizeKey(cleanName)}|${normalizeKey(cleanUnit)}`;
  const existing = workspace.pantry.find((item) => item.key === key);
  const now = new Date().toISOString();

  if (count === 0) {
    workspace.pantry = workspace.pantry.filter((item) => item.key !== key);
    workspace.updatedAt = now;
    return { removed: Boolean(existing), name: cleanName, unit: cleanUnit };
  }

  const item = { key, name: cleanName, quantity: count, unit: cleanUnit, updatedAt: now };
  if (existing) {
    workspace.pantry = workspace.pantry.map((entry) => (entry.key === key ? item : entry));
  } else {
    workspace.pantry.push(item);
  }
  workspace.updatedAt = now;
  return clone(item);
}

function buildShoppingList(workspace, { start_date, end_date, subtract_pantry = true }) {
  const meals = getMealPlan(workspace, { start_date, end_date });
  const groups = new Map();

  for (const meal of meals) {
    const recipe = recipeById(workspace, meal.recipeId);
    if (!recipe) continue;
    const factor = meal.servings / recipe.servings;
    for (const ingredient of recipe.ingredients) {
      const key = `${normalizeKey(ingredient.name)}|${normalizeKey(ingredient.unit)}`;
      const current = groups.get(key) || {
        name: ingredient.name,
        unit: ingredient.unit,
        quantity: 0,
        unquantified: false,
        recipes: new Set()
      };
      if (ingredient.quantity === null) current.unquantified = true;
      else current.quantity += ingredient.quantity * factor;
      current.recipes.add(recipe.name);
      groups.set(key, current);
    }
  }

  const pantry = new Map(workspace.pantry.map((item) => [item.key, item]));
  return [...groups.entries()]
    .map(([key, group]) => {
      const have = subtract_pantry ? (pantry.get(key)?.quantity || 0) : 0;
      const needed = group.unquantified ? null : Math.max(0, roundQuantity(group.quantity - have));
      return {
        name: group.name,
        unit: group.unit,
        requiredQuantity: group.unquantified ? null : roundQuantity(group.quantity),
        pantryQuantityUsed: group.unquantified ? null : roundQuantity(Math.min(group.quantity, have)),
        buyQuantity: needed,
        recipes: [...group.recipes]
      };
    })
    .filter((item) => item.buyQuantity === null || item.buyQuantity > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}

function getMealContext(workspace, { start_date, end_date }) {
  return {
    period: { start_date, end_date },
    recipes: workspace.recipes.map((recipe) => ({
      id: recipe.id,
      name: recipe.name,
      servings: recipe.servings,
      totalMinutes: recipe.prepMinutes + recipe.cookMinutes,
      tags: recipe.tags,
      ingredients: recipe.ingredients.map((item) => item.name)
    })),
    pantry: listPantry(workspace),
    mealPlan: getMealPlan(workspace, { start_date, end_date }),
    shoppingList: buildShoppingList(workspace, { start_date, end_date, subtract_pantry: true })
  };
}

function unitInfo(value) {
  const normalized = normalizeKey(value);
  if (!normalized) return { dimension: "count", factor: 1, raw: "" };
  return UNIT_CONVERSIONS[normalized]
    ? { ...UNIT_CONVERSIONS[normalized], raw: normalized }
    : { dimension: `raw:${normalized}`, factor: 1, raw: normalized };
}

function quoteCost(item, quote) {
  if (item.buyQuantity === null || item.buyQuantity === undefined) return null;
  const needed = Number(item.buyQuantity);
  const pack = Number(quote.packageQuantity);
  const price = Number(quote.price);
  if (!Number.isFinite(needed) || needed < 0 || !Number.isFinite(pack) || pack <= 0 || !Number.isFinite(price) || price < 0) {
    return null;
  }
  const neededUnit = unitInfo(item.unit);
  const packUnit = unitInfo(quote.packageUnit);
  if (neededUnit.dimension !== packUnit.dimension) return null;
  const requiredBase = needed * neededUnit.factor;
  const packageBase = pack * packUnit.factor;
  const packages = Math.max(1, Math.ceil((requiredBase - Number.EPSILON) / packageBase));
  return { packages, cost: roundMoney(packages * price) };
}

function isExpired(quote, todayKey) {
  if (!quote.validUntil) return false;
  return quote.validUntil < todayKey;
}

function quoteMatchesLocation(pricing, quote) {
  if (!pricing.location || !quote.location) return true;
  return normalizeKey(quote.location) === normalizeKey(pricing.location);
}

function matchingQuotes(pricing, item, todayKey) {
  const candidates = pricing.quotes.filter((quote) =>
    normalizeKey(quote.ingredient) === normalizeKey(item.name) &&
    !isExpired(quote, todayKey) &&
    quoteMatchesLocation(pricing, quote)
  );
  if (!pricing.preferredStores.length) return candidates;
  const wanted = new Set(pricing.preferredStores.map(normalizeKey));
  const preferred = candidates.filter((quote) => wanted.has(normalizeKey(quote.store)));
  return preferred.length ? preferred : candidates;
}

function bestQuote(pricing, item, todayKey) {
  return matchingQuotes(pricing, item, todayKey)
    .map((quote) => ({ quote, purchase: quoteCost(item, quote) }))
    .filter((entry) => entry.purchase)
    .sort((a, b) => a.purchase.cost - b.purchase.cost || Number(a.quote.price) - Number(b.quote.price))[0] || null;
}

function pricedShoppingList(workspace, input = {}) {
  const period = resolvePeriod(input);
  const todayKey = period.as_of || dateKey(new Date());
  const range = { start_date: period.start_date, end_date: period.end_date };
  const items = buildShoppingList(workspace, { ...range, subtract_pantry: true });
  const pricing = workspace.pricing;
  let total = 0;
  let pricedCount = 0;

  const pricedItems = items.map((item) => {
    const match = bestQuote(pricing, item, todayKey);
    if (match) {
      total += match.purchase.cost;
      pricedCount += 1;
    }
    return {
      ...item,
      estimate: match ? {
        cost: match.purchase.cost,
        packages: match.purchase.packages,
        store: match.quote.store,
        packageQuantity: match.quote.packageQuantity,
        packageUnit: match.quote.packageUnit,
        packagePrice: match.quote.price,
        promotion: match.quote.promotion || "",
        validUntil: match.quote.validUntil || "",
        sourceUrl: match.quote.sourceUrl || "",
        updatedAt: match.quote.updatedAt || null
      } : null
    };
  });

  return {
    period: range,
    location: pricing.location,
    preferredStores: [...pricing.preferredStores],
    currency: pricing.currency,
    total: roundMoney(total),
    pricedCount,
    itemCount: items.length,
    complete: items.length > 0 && pricedCount === items.length,
    items: pricedItems
  };
}

function shoppingPriceContext(workspace, input = {}) {
  const result = pricedShoppingList(workspace, input);
  const todayKey = input.as_of ? (parseDateKey(input.as_of), input.as_of) : dateKey(new Date());
  return {
    location: workspace.pricing.location,
    preferredStores: [...workspace.pricing.preferredStores],
    currency: workspace.pricing.currency,
    period: result.period,
    shoppingList: result.items.map((item) => ({
      name: item.name,
      unit: item.unit,
      buyQuantity: item.buyQuantity,
      recipes: item.recipes,
      currentEstimate: item.estimate
    })),
    savedQuotes: workspace.pricing.quotes.filter((quote) => !isExpired(quote, todayKey) && quoteMatchesLocation(workspace.pricing, quote))
  };
}

function setShoppingProfile(workspace, { location = "", preferred_stores = [], currency = UNKNOWN_CURRENCY } = {}) {
  if (!Array.isArray(preferred_stores)) throw new Error("Preferred stores must be an array.");
  const nextCurrency = normalizeText(currency).toUpperCase() || UNKNOWN_CURRENCY;
  if (!/^[A-Z]{3}$/.test(nextCurrency)) throw new Error("Currency must be a three-letter ISO 4217 code.");
  const nextStores = [...new Set(preferred_stores.map(normalizeText).filter(Boolean))];
  if (nextCurrency !== workspace.pricing.currency) workspace.pricing.quotes = [];
  workspace.pricing.location = normalizeText(location);
  workspace.pricing.preferredStores = nextStores;
  workspace.pricing.currency = nextCurrency;
  workspace.pricing.updatedAt = new Date().toISOString();
  return {
    location: workspace.pricing.location,
    preferredStores: [...workspace.pricing.preferredStores],
    currency: workspace.pricing.currency
  };
}

function setShoppingCurrency(workspace, { currency } = {}) {
  const code = normalizeText(currency).toUpperCase();
  if (!/^[A-Z]{3}$/.test(code) || code === UNKNOWN_CURRENCY) {
    throw new Error("currency must be a real three-letter ISO 4217 code.");
  }
  return setShoppingProfile(workspace, {
    location: workspace.pricing.location,
    preferred_stores: workspace.pricing.preferredStores,
    currency: code
  });
}

function savePriceQuotes(workspace, input = {}) {
  const quotes = input.quotes;
  if (!Array.isArray(quotes) || !quotes.length) throw new Error("quotes must contain at least one price quote.");
  if (workspace.pricing.currency === UNKNOWN_CURRENCY) {
    throw new Error("Set the shopping currency before saving price quotes.");
  }
  const now = new Date().toISOString();
  const todayKey = input.as_of ? (parseDateKey(input.as_of), input.as_of) : dateKey(new Date());

  const prepared = quotes.map((entry) => {
    const ingredient = requireText(entry.ingredient, "Ingredient");
    const store = requireText(entry.store, "Store");
    const packageQuantity = Number(entry.package_quantity);
    const price = Number(entry.price);
    if (!Number.isFinite(packageQuantity) || packageQuantity <= 0) {
      throw new Error(`Invalid package quantity for ${ingredient}.`);
    }
    if (!Number.isFinite(price) || price < 0) {
      throw new Error(`Invalid price for ${ingredient}.`);
    }
    const validUntil = normalizeText(entry.valid_until);
    if (validUntil) parseDateKey(validUntil);
    const sourceUrl = normalizeText(entry.source_url) ? normalizeUrl(entry.source_url, "Price source URL") : "";
    return {
      id: randomUUID(),
      ingredient,
      packageQuantity,
      packageUnit: normalizeText(entry.package_unit),
      price: roundMoney(price),
      store,
      location: normalizeText(entry.location || workspace.pricing.location),
      promotion: normalizeText(entry.promotion),
      validUntil,
      sourceUrl,
      updatedAt: now
    };
  });

  for (const record of prepared) {
    const quoteKey = `${normalizeKey(record.ingredient)}|${normalizeKey(record.store)}|${record.packageQuantity}|${normalizeKey(record.packageUnit)}|${normalizeKey(record.location)}`;
    workspace.pricing.quotes = workspace.pricing.quotes.filter(
      (quote) => `${normalizeKey(quote.ingredient)}|${normalizeKey(quote.store)}|${quote.packageQuantity}|${normalizeKey(quote.packageUnit)}|${normalizeKey(quote.location)}` !== quoteKey
    );
    workspace.pricing.quotes.push(record);
  }
  workspace.pricing.quotes = workspace.pricing.quotes.filter((quote) => !isExpired(quote, todayKey));
  workspace.pricing.updatedAt = now;
  return pricedShoppingList(workspace, input);
}

function clearPriceQuotes(workspace) {
  const removed = workspace.pricing.quotes.length;
  workspace.pricing.quotes = [];
  workspace.pricing.updatedAt = new Date().toISOString();
  return { removed };
}

function importMealData(workspace, { data } = {}) {
  const validated = validateCoreData(data);
  workspace.version = 1;
  workspace.recipes = validated.recipes;
  workspace.plans = validated.plans;
  workspace.pantry = validated.pantry;
  workspace.createdAt = validated.createdAt;
  workspace.updatedAt = validated.updatedAt;
  return {
    imported: true,
    recipes: workspace.recipes.length,
    plannedMeals: workspace.plans.length,
    pantryItems: workspace.pantry.length,
    updatedAt: workspace.updatedAt
  };
}

function listSources(workspace, { type = "", recipe_id = "" } = {}) {
  return clone(workspace.sources.sources.filter((item) => (!type || item.type === type) && (!recipe_id || item.recipeId === recipe_id)));
}

function saveSource(workspace, input) {
  const url = normalizeUrl(input.url);
  const existing = input.id ? workspace.sources.sources.find((item) => item.id === input.id) : null;
  if (input.id && !existing) throw new Error("Source not found.");
  const relation = normalizeText(input.recipe_id || input.recipeId);
  if (relation && !recipeById(workspace, relation)) throw new Error("Linked recipe not found.");
  const now = new Date().toISOString();
  const source = {
    id: existing?.id || randomUUID(),
    title: requireText(input.title, "Source title"),
    url,
    type: inferSourceType(url, input.type),
    provider: normalizeText(input.provider) || inferProvider(url),
    note: normalizeText(input.note),
    recipeId: relation,
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };
  if (existing) {
    workspace.sources.sources = workspace.sources.sources.map((item) => (item.id === source.id ? source : item));
  } else {
    workspace.sources.sources.unshift(source);
  }
  return clone(source);
}

function deleteSource(workspace, { source_id }) {
  const before = workspace.sources.sources.length;
  workspace.sources.sources = workspace.sources.sources.filter((item) => item.id !== source_id);
  if (workspace.sources.sources.length === before) throw new Error("Source not found.");
  return { deletedSourceId: source_id };
}

function getPreferences(workspace) {
  return clone(workspace.preferences);
}

function setPreferences(workspace, input = {}) {
  const next = clone(workspace.preferences);
  if (Object.hasOwn(input, "household_size")) next.householdSize = prefNumberOrNull(input.household_size, 1);
  if (next.householdSize !== null && !Number.isInteger(next.householdSize)) {
    throw new Error("Household size must be a whole number.");
  }
  if (Object.hasOwn(input, "dietary_restrictions")) next.dietaryRestrictions = stringList(input.dietary_restrictions);
  if (Object.hasOwn(input, "allergies")) next.allergies = stringList(input.allergies);
  if (Object.hasOwn(input, "dislikes")) next.dislikes = stringList(input.dislikes);
  if (Object.hasOwn(input, "equipment")) next.equipment = stringList(input.equipment);
  if (Object.hasOwn(input, "max_cook_minutes")) next.maxCookMinutes = prefNumberOrNull(input.max_cook_minutes, 0);
  if (Object.hasOwn(input, "goals")) next.goals = stringList(input.goals);
  if (Object.hasOwn(input, "budget_amount")) next.budget.amount = prefNumberOrNull(input.budget_amount, 0);
  if (Object.hasOwn(input, "budget_currency")) {
    const currency = normalizeText(input.budget_currency).toUpperCase();
    if (currency && !/^[A-Z]{3}$/.test(currency)) {
      throw new Error("Budget currency must be a three-letter ISO 4217 code.");
    }
    next.budget.currency = currency;
  }
  next.updatedAt = new Date().toISOString();
  workspace.preferences = next;
  return clone(next);
}

function parseBoolean(value, flagName) {
  if (typeof value === "boolean") return value;
  const lowered = String(value).toLowerCase();
  if (["true", "1", "yes"].includes(lowered)) return true;
  if (["false", "0", "no"].includes(lowered)) return false;
  throw new Error(`${flagName} must be true or false.`);
}

function parseArgs(argv) {
  const args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "-h" || token === "--help") {
      args.flags.help = true;
      continue;
    }
    if (!token.startsWith("--")) {
      args._.push(token);
      continue;
    }
    const eqIndex = token.indexOf("=");
    if (eqIndex !== -1) {
      args.flags[token.slice(2, eqIndex)] = token.slice(eqIndex + 1);
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      args.flags[key] = true;
    } else {
      args.flags[key] = next;
      i++;
    }
  }
  return args;
}

function buildPayload(flags) {
  let payload = {};
  if (flags["input-file"]) {
    const raw = readFileSync(path.resolve(String(flags["input-file"])), "utf8");
    try {
      payload = JSON.parse(raw);
    } catch {
      throw new Error(`--input-file is not valid JSON: ${flags["input-file"]}`);
    }
  } else if (flags.input) {
    try {
      payload = JSON.parse(String(flags.input));
    } catch {
      throw new Error("--input must be valid JSON.");
    }
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Input payload must be a JSON object.");
  }

  const mapped = { ...payload };
  if (flags["start-date"] !== undefined) mapped.start_date = String(flags["start-date"]);
  if (flags["end-date"] !== undefined) mapped.end_date = String(flags["end-date"]);
  if (flags["as-of"] !== undefined) mapped.as_of = String(flags["as-of"]);
  if (flags["subtract-pantry"] !== undefined) mapped.subtract_pantry = parseBoolean(flags["subtract-pantry"], "--subtract-pantry");
  if (flags["recipe-id"] !== undefined) mapped.recipe_id = String(flags["recipe-id"]);
  if (flags["source-id"] !== undefined) mapped.source_id = String(flags["source-id"]);
  if (flags.servings !== undefined) mapped.servings = Number(flags.servings);
  if (flags.query !== undefined) mapped.query = String(flags.query);
  if (flags.tags !== undefined) mapped.tags = String(flags.tags).split(",").map((s) => s.trim()).filter(Boolean);
  if (flags["max-total-minutes"] !== undefined) mapped.max_total_minutes = Number(flags["max-total-minutes"]);
  if (flags.date !== undefined) mapped.date = String(flags.date);
  if (flags["meal-type"] !== undefined) mapped.meal_type = String(flags["meal-type"]);
  if (flags.name !== undefined) mapped.name = String(flags.name);
  if (flags.quantity !== undefined) mapped.quantity = Number(flags.quantity);
  if (flags.unit !== undefined) mapped.unit = String(flags.unit);
  if (flags.location !== undefined) mapped.location = String(flags.location);
  if (flags["preferred-stores"] !== undefined) {
    mapped.preferred_stores = String(flags["preferred-stores"]).split(",").map((s) => s.trim()).filter(Boolean);
  }
  if (flags.currency !== undefined) mapped.currency = String(flags.currency);
  if (flags.type !== undefined) mapped.type = String(flags.type);
  return mapped;
}

const HELP_TEXT = `Pantry Meal Planner CLI (Mode B — Headless Fallback)
Usage:
  node scripts/planner.mjs <subcommand> [--file <path>] [options]

Global Flags:
  --file <path>           Workspace JSON path (default: ./workspace.json)
  --input <json>          JSON object payload matching the tool schema
  --input-file <path>     Read JSON object payload from a file
  --as-of <YYYY-MM-DD>    Reference date for quote expiry and default week
  -h, --help              Show this help message

Subcommands:
  init [--from <path>]    Create a workspace file (blank or copied from fixture)

  Context & Profile:
    meal_context          --start-date YYYY-MM-DD --end-date YYYY-MM-DD
    get_preferences
    set_preferences       --input '{"household_size":2,"allergies":["peanuts"]}'

  Recipes & Planning:
    list_recipes          [--query text] [--tags a,b] [--max-total-minutes N]
    get_recipe            --recipe-id ID [--servings N]
    save_recipe           --input '{...}' | --input-file recipe.json
    delete_recipe         --recipe-id ID
    get_meal_plan         --start-date YYYY-MM-DD --end-date YYYY-MM-DD
    plan_meal             --date YYYY-MM-DD --meal-type breakfast|lunch|dinner --recipe-id ID --servings N
    plan_meals            --input '{"meals":[...]}'
    remove_meal           --date YYYY-MM-DD --meal-type breakfast|lunch|dinner

  Pantry & Shopping:
    list_pantry
    set_pantry_item       --name NAME --quantity N [--unit UNIT]
    build_shopping_list   --start-date YYYY-MM-DD --end-date YYYY-MM-DD [--subtract-pantry true|false]
    shopping_price_context [--start-date YYYY-MM-DD --end-date YYYY-MM-DD]
    set_shopping_profile  --location LOC --preferred-stores a,b --currency ISO
    set_shopping_currency --currency ISO
    save_price_quotes     --input '{"quotes":[...]}'
    priced_shopping_list  [--start-date YYYY-MM-DD --end-date YYYY-MM-DD]
    clear_price_quotes

  Data Portability & Sources:
    export_meal_data
    import_meal_data      --input '{"data":{...}}' | --input-file backup.json
    list_sources          [--type video|article|reference] [--recipe-id ID]
    save_source           --input '{...}'
    delete_source         --source-id ID

Examples:
  node scripts/planner.mjs init --file ./workspace.json --from assets/sample-workspace.json
  node scripts/planner.mjs set_pantry_item --file ./workspace.json --name Rice --quantity 250 --unit g
  node scripts/planner.mjs build_shopping_list --file ./workspace.json --start-date 2026-12-28 --end-date 2027-01-03
  node scripts/planner.mjs priced_shopping_list --file ./workspace.json --start-date 2026-12-28 --end-date 2027-01-03 --as-of 2026-12-29
`;

function outputSuccess(data, message) {
  process.stdout.write(`${JSON.stringify({ ok: true, message, data }, null, 2)}\n`);
}

function main() {
  const { _, flags } = parseArgs(process.argv.slice(2));
  const command = _[0];

  if (flags.help || !command) {
    if (!command && !flags.help) {
      process.stderr.write("Error: Missing subcommand. Run with --help for usage.\n");
      process.exit(1);
    }
    process.stdout.write(HELP_TEXT);
    return;
  }

  const filePath = String(flags.file || DEFAULT_FILE);

  if (command === "init") {
    const workspace = flags.from
      ? validateWorkspace(JSON.parse(readFileSync(path.resolve(String(flags.from)), "utf8")))
      : freshWorkspace();
    writeWorkspaceAtomic(filePath, workspace);
    outputSuccess(
      {
        file: path.resolve(filePath),
        recipes: workspace.recipes.length,
        plans: workspace.plans.length,
        pantry: workspace.pantry.length,
        quotes: workspace.pricing.quotes.length
      },
      "Workspace initialized."
    );
    return;
  }

  const input = buildPayload(flags);
  const workspace = loadWorkspace(filePath);

  let data;
  let message;
  let dirty = false;

  switch (command) {
    case "meal_context":
      data = getMealContext(workspace, resolvePeriod(input));
      message = "Meal-planning context loaded.";
      break;
    case "list_recipes":
      data = listRecipes(workspace, input);
      message = "Recipes loaded.";
      break;
    case "get_recipe":
      data = getRecipe(workspace, input);
      message = "Recipe loaded.";
      break;
    case "save_recipe":
      data = saveRecipe(workspace, input);
      message = "Recipe saved.";
      dirty = true;
      break;
    case "delete_recipe":
      data = deleteRecipe(workspace, input);
      message = "Recipe deleted.";
      dirty = true;
      break;
    case "get_meal_plan":
      data = getMealPlan(workspace, resolvePeriod(input));
      message = "Meal plan loaded.";
      break;
    case "plan_meal":
      data = planMeal(workspace, input);
      message = "Meal planned.";
      dirty = true;
      break;
    case "plan_meals":
      data = planMeals(workspace, input);
      message = `${input.meals?.length ?? 0} meals planned.`;
      dirty = true;
      break;
    case "remove_meal":
      data = removeMeal(workspace, input);
      message = "Meal removed.";
      dirty = true;
      break;
    case "list_pantry":
      data = listPantry(workspace);
      message = "Pantry loaded.";
      break;
    case "set_pantry_item":
      data = setPantryItem(workspace, input);
      message = "Pantry updated.";
      dirty = true;
      break;
    case "build_shopping_list": {
      const period = resolvePeriod(input);
      data = buildShoppingList(workspace, {
        start_date: period.start_date,
        end_date: period.end_date,
        subtract_pantry: input.subtract_pantry ?? true
      });
      message = "Shopping list calculated.";
      break;
    }
    case "shopping_price_context":
      data = shoppingPriceContext(workspace, input);
      message = "Shopping price context loaded.";
      break;
    case "set_shopping_profile":
      data = setShoppingProfile(workspace, input);
      message = "Shopping profile saved.";
      dirty = true;
      break;
    case "set_shopping_currency":
      data = setShoppingCurrency(workspace, input);
      message = `Shopping currency set to ${data.currency}.`;
      dirty = true;
      break;
    case "save_price_quotes":
      data = savePriceQuotes(workspace, input);
      message = `${input.quotes.length} price quotes saved.`;
      dirty = true;
      break;
    case "priced_shopping_list":
      data = pricedShoppingList(workspace, input);
      message = "Priced shopping list calculated.";
      break;
    case "clear_price_quotes":
      data = clearPriceQuotes(workspace);
      message = "Saved price quotes cleared.";
      dirty = true;
      break;
    case "export_meal_data":
      data = coreSnapshot(workspace);
      message = "Meal data exported.";
      break;
    case "import_meal_data":
      data = importMealData(workspace, input);
      message = "Meal data imported.";
      dirty = true;
      break;
    case "list_sources":
      data = listSources(workspace, input);
      message = "Sources loaded.";
      break;
    case "save_source":
      data = saveSource(workspace, input);
      message = "Source saved.";
      dirty = true;
      break;
    case "delete_source":
      data = deleteSource(workspace, input);
      message = "Source deleted.";
      dirty = true;
      break;
    case "get_preferences":
      data = getPreferences(workspace);
      message = "Planning preferences loaded.";
      break;
    case "set_preferences":
      data = setPreferences(workspace, input);
      message = "Planning preferences saved.";
      dirty = true;
      break;
    default:
      throw new Error(`Unknown subcommand: ${command}. Run with --help for usage.`);
  }

  if (dirty) writeWorkspaceAtomic(filePath, workspace);
  outputSuccess(data, message);
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error: ${message}\n`);
  process.exit(1);
}
