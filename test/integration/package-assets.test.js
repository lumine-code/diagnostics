const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(root, rel));
// The keymap/menu files are JSONC (JSON with comments and trailing commas).
// Strip whole-line comments and trailing commas before JSON.parse so the tests
// can validate their structure without pulling in a JSONC parser.
const parseJsonc = (rel) =>
  JSON.parse(
    read(rel)
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/,(\s*[}\]])/g, "$1"),
  );

// The front end was extracted from `linter`, which keeps the hub. These guard
// the boundary: every command, config key and selector this package ships is
// its own, and nothing it needs was left behind.
describe("diagnostics package assets", () => {
  it("ships keymaps and menus as JSONC, not CSON or plain JSON", () => {
    assert.equal(exists("keymaps/main.jsonc"), true);
    assert.equal(exists("menus/main.jsonc"), true);
    assert.equal(exists("keymaps/main.json"), false);
    assert.equal(exists("menus/main.json"), false);
  });

  it("claims alt-l for the reveal tier, on its own command", () => {
    const keymap = parseJsonc("keymaps/main.jsonc");
    assert.equal(keymap["lumine-workspace"]["alt-l"], "diagnostics:toggle-focus");
    // The panel's own keys sit under its root class, never at workspace scope.
    assert.equal(keymap[".diagnostics"]["escape"], "core:cancel");
    assert.equal(keymap["lumine-workspace"]["escape"], undefined);
  });

  it("names only its own commands, in the menu and the keymap", () => {
    const files = ["menus/main.jsonc", "keymaps/main.jsonc"];
    for (const file of files) {
      const source = read(file);
      assert.ok(!source.includes("linter:"));
    }
    const menu = parseJsonc("menus/main.jsonc");
    const flat = JSON.stringify(menu);
    assert.ok(flat.includes("diagnostics:toggle"));
    // Menu entries must use the singular `command` key.
    assert.ok(!flat.includes('"commands"'));
  });

  it("puts the row commands in a context menu, fenced by separators", () => {
    const menu = parseJsonc("menus/main.jsonc");
    const rows = menu["context-menu"][".diagnostics .diagnostics-row"];
    assert.equal(rows[0].type, "separator");
    assert.equal(rows[rows.length - 1].type, "separator");
    assert.deepEqual(rows.map((item) => item.command).filter(Boolean), [
      "diagnostics:open-details",
      "diagnostics:copy-description",
      "diagnostics:copy-details",
    ]);
  });

  it("ships a CSS stylesheet built on custom properties, not Less", () => {
    assert.equal(exists("styles/main.css"), true);
    const css = read("styles/main.css");
    assert.ok(css.includes("var(--"));
    // Check the code, not the explanatory header comment, for Less leftovers.
    const cssWithoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(!cssWithoutComments.includes('@import "ui-variables"'));
    assert.doesNotMatch(cssWithoutComments, /\bfade\(|\bcontrast\(|\blighten\(|\bdarken\(/);
  });

  it("carries the panel and the status tile, and none of the hub's decorations", () => {
    const css = read("styles/main.css");
    assert.ok(css.includes(".diagnostics {"));
    assert.ok(css.includes(".diagnostics-status {"));
    // Underlines, gutter dots and the hover surface stayed with the hub.
    assert.ok(!css.includes(".diagnostics-text"));
    assert.ok(!css.includes(".diagnostics-line-number"));
    assert.ok(!css.includes(".diagnostics-hover"));
  });

  it("is named `diagnostics` and declares the seam it lives on", () => {
    const pkg = JSON.parse(read("package.json"));
    assert.equal(pkg.name, "diagnostics");
    assert.equal(pkg.author, "lumine-code");
    assert.equal(pkg.repository, "https://github.com/lumine-code/diagnostics");
    assert.notEqual(pkg.dependencies["@lumine-code/etch"], undefined);
    assert.equal(pkg.providedServices["linter.ui"].versions["1.0.0"], "provideLinterUI");
    assert.equal(pkg.consumedServices["status-bar"].versions["^2.0.0"], "consumeStatusBar");
    assert.equal(pkg.deserializers.Diagnostics, "deserializePanel");
    // A deserializer runs during window startup without activating the package,
    // so what it needs is built in `initialize`. Exporting one is part of
    // declaring the other.
    assert.equal(typeof require("../../lib/main").initialize, "function");
  });

  it("scopes every config key to itself", () => {
    const pkg = JSON.parse(read("package.json"));
    assert.deepEqual(Object.keys(pkg.configSchema).sort(), ["defaultSortMethod", "statusMode"]);
    for (const file of fs.readdirSync(path.join(root, "lib"))) {
      if (!/\.jsx?$/.test(file)) continue;
      const source = read(path.join("lib", file));
      for (const key of Object.keys(pkg.configSchema)) {
        assert.ok(!source.includes(`"linter.${key}"`));
      }
    }
  });

  // The hub is reached through the handle it hands over, never by reaching into
  // another package's files.
  it("requires nothing from the hub's checkout", () => {
    for (const file of fs.readdirSync(path.join(root, "lib"))) {
      if (!/\.jsx?$/.test(file)) continue;
      assert.doesNotMatch(read(path.join("lib", file)), /require\(["'][.]{2}\/[.]{2}\//);
      assert.ok(!read(path.join("lib", file)).includes('"linter:'));
    }
  });
});
