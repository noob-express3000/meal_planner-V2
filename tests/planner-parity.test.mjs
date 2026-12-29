import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { webcrypto } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const skillDir = path.join(root, ".agents", "skills", "pantry-meal-planner");
const cliPath = path.join(skillDir, "scripts", "planner.mjs");
const samplePath = path.join(skillDir, "assets", "sample-workspace.json");
const html = readFileSync(path.join(root, "index.html"), "utf8");
const scripts = [...html.matchAll(/<script\s+src="\.\/(.*?)"[^>]*><\/script>/g)].map((m) => m[1]);
const snapshot = (v) => JSON.parse(JSON.stringify(v));

function localDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

class Element {
  constructor() {
    this.children = [];
    this.dataset = {};
    this.value = "";
    this.textContent = "";
    this.listeners = {};
    this.attributes = {};
    this.className = "";
    this.classList = { add() {}, remove() {}, toggle() {} };
  }
  set innerHTML(value) { this.html = value; this.children = []; }
  get innerHTML() { return this.html || ""; }
  querySelector() { return new Element(); }
  querySelectorAll() { return []; }
  append(...items) { this.children.push(...items); }
  prepend(...items) { this.children.unshift(...items); }
  replaceChildren(...items) { this.children = items; }
  before() {}
  remove() {}
  click() {}
  focus() {}
  close() {}
  showModal() {}
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
}

async function loadBrowserApp(fixture) {
  const core = {
    version: 1,
    recipes: fixture.recipes,
    plans: fixture.plans,
    pantry: fixture.pantry,
    createdAt: fixture.createdAt,
    updatedAt: fixture.updatedAt
  };
  const storage = new Map([
    ["meal-planner.webmcp.v1", JSON.stringify(core)],
    ["meal-planner.preferences.v1", JSON.stringify(fixture.preferences)],
    ["meal-planner.sources.v1", JSON.stringify(fixture.sources)],
    ["meal-planner.shopping-pricing.v1", JSON.stringify(fixture.pricing)]
  ]);
  const elements = new Map();
  const listeners = new Map();
  const registered = new Map();
  const document = {
    body: new Element(),
    head: new Element(),
    createElement: () => new Element(),
    querySelector(selector) {
      if (selector === "#importButton" && !elements.has("installedImport")) return null;
      if (selector === "#shoppingPriceControls" && !elements.has("installedPricing")) return null;
      if (!elements.has(selector)) elements.set(selector, new Element());
      const el = elements.get(selector);
      el.parentElement ||= new Element();
      return el;
    },
    querySelectorAll: () => [],
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) || []) fn(event);
    }
  };
  document.modelContext = {
    async registerTool(tool) { registered.set(tool.name, tool); },
    async getTools() { return [...registered.values()]; },
    addEventListener() {}
  };
  const context = vm.createContext({
    document,
    console: { error() {}, debug() {} },
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k)
    },
    navigator: {},
    URL,
    Intl,
    Date,
    Event,
    crypto: webcrypto,
    setTimeout: () => 0,
    clearTimeout() {},
    queueMicrotask,
    Option: Element,
    alert() {},
    confirm: () => true
  });
  context.window = context;
  for (const file of scripts) {
    vm.runInContext(readFileSync(path.join(root, file), "utf8"), context, { filename: file });
  }
  document.dispatchEvent(new Event("DOMContentLoaded"));
  await new Promise(setImmediate);
  vm.runInContext('visibleWeek = mondayOf(parseDateKey("2026-12-28"));', context);

  async function data(name, input = {}) {
    const result = snapshot(await registered.get(name).execute(input));
    const parsed = JSON.parse(result.content[0].text);
    assert.equal(parsed.ok, true, parsed.error);
    return parsed.data;
  }
  return { data, count: registered.size };
}

function runCli(args) {
  const out = execFileSync(process.execPath, [cliPath, ...args], { encoding: "utf8" });
  const parsed = JSON.parse(out);
  assert.equal(parsed.ok, true);
  return parsed.data;
}

function runCliRaw(args) {
  return spawnSync(process.execPath, [cliPath, ...args], { encoding: "utf8" });
}

test("exact parity between browser WebMCP tools and headless planner CLI", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "meal-parity-"));
  const wsPath = path.join(tmpDir, "workspace.json");
  try {
    copyFileSync(samplePath, wsPath);
    const fixture = JSON.parse(readFileSync(samplePath, "utf8"));
    const browser = await loadBrowserApp(fixture);
    assert.equal(browser.count, 25);

    const period = { start_date: "2026-12-28", end_date: "2027-01-03" };
    const today = localDateKey();

    // Scaling parity
    for (const servings of [1, 3, 5]) {
      assert.deepEqual(
        runCli(["get_recipe", "--file", wsPath, "--recipe-id", "recipe-bean-tacos", "--servings", String(servings)]),
        await browser.data("get_recipe", { recipe_id: "recipe-bean-tacos", servings })
      );
    }

    // Shopping list & pantry subtraction parity (both subtract modes)
    for (const subtract of [true, false]) {
      assert.deepEqual(
        runCli([
          "build_shopping_list",
          "--file", wsPath,
          "--start-date", period.start_date,
          "--end-date", period.end_date,
          "--subtract-pantry", String(subtract)
        ]),
        await browser.data("build_shopping_list", { ...period, subtract_pantry: subtract })
      );
    }

    // Full meal context parity
    assert.deepEqual(
      runCli(["meal_context", "--file", wsPath, "--start-date", period.start_date, "--end-date", period.end_date]),
      await browser.data("meal_context", period)
    );

    // Whole-package pricing parity
    const cliPriced = runCli([
      "priced_shopping_list",
      "--file", wsPath,
      "--start-date", period.start_date,
      "--end-date", period.end_date,
      "--as-of", today
    ]);
    const browserPriced = await browser.data("priced_shopping_list");
    assert.deepEqual(cliPriced, browserPriced);
    assert.equal(cliPriced.total, 21.5);
    assert.equal(cliPriced.pricedCount, 7);
    assert.equal(cliPriced.itemCount, 10);
    assert.equal(cliPriced.complete, false);
    // Preferred store check: Chickpeas picks Corner Market ($3.20 for 2x400g) over cheaper Warehouse Grocer
    const chickpeas = cliPriced.items.find((i) => i.name === "Chickpeas");
    assert.equal(chickpeas.buyQuantity, 600);
    assert.equal(chickpeas.estimate.store, "Corner Market");
    assert.equal(chickpeas.estimate.packages, 2);
    assert.equal(chickpeas.estimate.cost, 3.2);
    // Fallback store check: Black beans uses Warehouse Grocer ($2.80 for 2x400g)
    const beans = cliPriced.items.find((i) => i.name === "Black beans");
    assert.equal(beans.buyQuantity, 525);
    assert.equal(beans.estimate.store, "Warehouse Grocer");
    assert.equal(beans.estimate.packages, 2);
    assert.equal(beans.estimate.cost, 2.8);
    // Expired quote excluded: Rolled oats has no estimate
    const oats = cliPriced.items.find((i) => i.name === "Rolled oats");
    assert.equal(oats.estimate, null);

    // Price context, preferences, sources, pantry, recipes parity
    assert.deepEqual(
      runCli([
        "shopping_price_context",
        "--file", wsPath,
        "--start-date", period.start_date,
        "--end-date", period.end_date,
        "--as-of", today
      ]),
      await browser.data("shopping_price_context")
    );
    assert.deepEqual(runCli(["get_preferences", "--file", wsPath]), await browser.data("get_preferences"));
    assert.deepEqual(runCli(["list_sources", "--file", wsPath]), await browser.data("list_sources"));
    assert.deepEqual(runCli(["list_pantry", "--file", wsPath]), await browser.data("list_pantry"));
    assert.deepEqual(runCli(["list_recipes", "--file", wsPath]), await browser.data("list_recipes"));
    const cliExport = runCli(["export_meal_data", "--file", wsPath]);
    const browserExport = await browser.data("export_meal_data");
    assert.deepEqual({ ...cliExport, updatedAt: undefined }, { ...browserExport, updatedAt: undefined });
    assert.ok(!Number.isNaN(Date.parse(cliExport.updatedAt)));
    assert.deepEqual(runCli(["export_meal_data", "--file", wsPath]), cliExport);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CLI CRUD, atomic writes, raw export import, and currency quote clearing", () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "meal-cli-"));
  const wsPath = path.join(tmpDir, "ws.json");
  try {
    // init from sample
    const initRes = runCli(["init", "--file", wsPath, "--from", samplePath]);
    assert.equal(initRes.recipes, 3);

    // plan_meals atomic rejection keeps workspace intact
    const before = readFileSync(wsPath, "utf8");
    const badBatch = runCliRaw([
      "plan_meals",
      "--file", wsPath,
      "--input", JSON.stringify({
        meals: [
          { date: "2026-12-30", meal_type: "lunch", recipe_id: "recipe-oat-porridge", servings: 1 },
          { date: "2026-12-30", meal_type: "dinner", recipe_id: "does-not-exist", servings: 1 }
        ]
      })
    ]);
    assert.notEqual(badBatch.status, 0);
    assert.match(badBatch.stderr, /Recipe not found/);
    assert.equal(readFileSync(wsPath, "utf8"), before);

    // set_pantry_item add then delete with 0
    runCli(["set_pantry_item", "--file", wsPath, "--name", "Honey", "--quantity", "5", "--unit", "tbsp"]);
    assert.equal(runCli(["list_pantry", "--file", wsPath]).length, 4);
    const rmRes = runCli(["set_pantry_item", "--file", wsPath, "--name", "Honey", "--quantity", "0", "--unit", "tbsp"]);
    assert.equal(rmRes.removed, true);
    assert.equal(runCli(["list_pantry", "--file", wsPath]).length, 3);

    // set_shopping_currency clears quotes
    runCli(["set_shopping_currency", "--file", wsPath, "--currency", "EUR"]);
    assert.equal(runCli(["shopping_price_context", "--file", wsPath]).savedQuotes.length, 0);

    // save_recipe, save_source, delete_recipe cascades meal plans
    const newRecipe = runCli([
      "save_recipe",
      "--file", wsPath,
      "--input", JSON.stringify({
        name: "Toast",
        servings: 1,
        prep_minutes: 1,
        cook_minutes: 2,
        tags: ["quick"],
        ingredients: [{ name: "Bread", quantity: 2, unit: "slice" }],
        instructions: ["Toast bread."]
      })
    ]);
    runCli(["save_source", "--file", wsPath, "--input", JSON.stringify({
      title: "Toast note",
      url: "https://example.test/toast",
      type: "article",
      recipe_id: newRecipe.id
    })]);
    runCli(["plan_meal", "--file", wsPath, "--date", "2026-12-31", "--meal-type", "breakfast", "--recipe-id", newRecipe.id, "--servings", "1"]);
    runCli(["delete_recipe", "--file", wsPath, "--recipe-id", newRecipe.id]);
    assert.equal(runCli(["get_meal_plan", "--file", wsPath, "--start-date", "2026-12-31", "--end-date", "2026-12-31"]).length, 0);

    // raw core-only export compatibility
    const exported = runCli(["export_meal_data", "--file", wsPath]);
    const rawPath = path.join(tmpDir, "core-only.json");
    writeFileSync(rawPath, JSON.stringify(exported), "utf8");
    assert.equal(runCli(["list_recipes", "--file", rawPath]).length, 3);
    assert.equal(runCli(["get_preferences", "--file", rawPath]).version, 1);

    // No temp files leaked
    const leaked = readdirSync(tmpDir).filter((name) => name.includes(".tmp-"));
    assert.deepEqual(leaked, []);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CLI --help and malformed-input error handling", () => {
  const help = runCliRaw(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /build_shopping_list/);
  assert.match(help.stdout, /priced_shopping_list/);
  assert.match(help.stdout, /save_price_quotes/);

  const cases = [
    [],
    ["not_a_real_command"],
    ["plan_meal", "--file", samplePath, "--date", "2026-02-30", "--meal-type", "dinner", "--recipe-id", "recipe-oat-porridge", "--servings", "1"],
    ["save_recipe", "--file", samplePath, "--input", "{bad-json"],
    ["set_shopping_currency", "--file", samplePath, "--currency", "XXX"],
    ["save_source", "--file", samplePath, "--input", JSON.stringify({ title: "Bad", url: "javascript:alert(1)", type: "article" })]
  ];
  for (const args of cases) {
    const res = runCliRaw(args);
    assert.notEqual(res.status, 0, `Expected non-zero exit for: ${args.join(" ")}`);
    assert.ok(res.stderr.trim().length > 0, `Expected stderr message for: ${args.join(" ")}`);
    assert.equal(res.stdout, "", `Expected empty stdout on error for: ${args.join(" ")}`);
  }

  // Corrupted workspace file must fail without overwriting
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "meal-corrupt-"));
  const badPath = path.join(tmpDir, "bad.json");
  try {
    writeFileSync(badPath, "{not valid", "utf8");
    const res = runCliRaw(["list_recipes", "--file", badPath]);
    assert.notEqual(res.status, 0);
    assert.equal(readFileSync(badPath, "utf8"), "{not valid");
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
