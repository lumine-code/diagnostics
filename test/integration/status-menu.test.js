const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { fakeHub } = require("../../spec/fake-hub");

describe("Diagnostics status action menu", () => {
  let tile, editor, cursorEditor, main, hub, messages;
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("status-bar");
    main = (await lumine.packages.activatePackage("diagnostics")).mainModule;
    editor = await lumine.workspace.open();
    editor.getElement().focus();
    cursorEditor = editor;
    messages = [];
    hub = fakeHub({ messages: () => messages, editor: () => cursorEditor });
    main.provideLinterUI().attach(hub);
    tile = lumine.workspace.getElement().querySelector(".diagnostics-status");
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("diagnostics");
  });
  it("shows all actions and reflects the current view mode", async () => {
    const menu = () => lumine.contextMenu.templateForElement(tile);
    assert.deepEqual(
      menu()
        .filter((item) => item.command)
        .map((item) => item.command),
      [
        "diagnostics:toggle",
        "diagnostics:toggle-focus",
        "diagnostics:next",
        "diagnostics:previous",
        "diagnostics:file-mode",
        "diagnostics:project-mode",
        "diagnostics:clear",
      ],
    );
    assert.equal(menu().find((item) => item.command === "diagnostics:file-mode").checked, true);
    await lumine.commands.dispatch(tile, "diagnostics:project-mode");
    assert.equal(menu().find((item) => item.command === "diagnostics:file-mode").checked, false);
    assert.equal(menu().find((item) => item.command === "diagnostics:project-mode").checked, true);
  });
  it("appends only the focus shortcut to its existing status text and follows keymap overrides", () => {
    const [tooltip] = lumine.tooltips.findTooltips(tile);
    const content = () => tooltip.getTooltipElement().querySelector(".tooltip-inner");
    tooltip.show();
    assert.equal(content().querySelectorAll(".keystroke").length, 1);
    assert.equal(
      content().querySelector(".keystroke").textContent,
      process.platform === "darwin" ? "⌥L" : "Alt+L",
    );
    assert.equal(
      content().textContent,
      "File diagnostics: no messages. Click to toggle the panel. " +
        (process.platform === "darwin" ? "⌥L" : "Alt+L"),
    );
    assert.ok(!content().textContent.includes("Toggle Diagnostics focus"));
    assert.equal(content().querySelector(".tooltip-composite"), null);
    tooltip.hide();
    const keys = lumine.keymaps.add("diagnostics-status-tooltip-spec", {
      "lumine-workspace": {
        "alt-l": "unset!",
        "ctrl-alt-j": "diagnostics:toggle-focus",
        "ctrl-alt-t": "diagnostics:toggle",
      },
    });
    try {
      tooltip.show();
      assert.equal(content().querySelectorAll(".keystroke").length, 1);
      assert.equal(
        content().querySelector(".keystroke").textContent,
        process.platform === "darwin" ? "⌃⌥J" : "Ctrl+Alt+J",
      );
      assert.equal(
        tile.getAttribute("aria-label"),
        "File diagnostics: no messages. Click to toggle the panel.",
      );
    } finally {
      tooltip.hide();
      keys.dispose();
    }
  });
  it("gives application-menu aliases the same exclusive mode state", async () => {
    const state = (command) =>
      lumine.commands.getCommandState(command, { target: editor.getElement() });
    assert.equal(state("diagnostics:toggle"), null);
    assert.equal(state("diagnostics:toggle-focus"), null);
    assert.deepEqual(state("diagnostics:file-mode"), { type: "radio", checked: true });
    assert.deepEqual(state("diagnostics:project-mode"), { type: "radio", checked: false });
    await lumine.commands.dispatch(editor.getElement(), "diagnostics:project-mode");
    assert.deepEqual(state("diagnostics:file-mode"), { type: "radio", checked: false });
    assert.deepEqual(state("diagnostics:project-mode"), { type: "radio", checked: true });
  });
  it("shows Alt-L only for focusing and navigation shortcuts only while an editor has focus", () => {
    const keys = lumine.keymaps.add("diagnostics-status-editor-shortcuts-spec", {
      "lumine-text-editor:not([mini])": {
        "alt-'": "diagnostics:next",
        "alt-;": "diagnostics:previous",
      },
    });
    try {
      const menu = () => lumine.contextMenu.templateForElement(tile);
      const items = menu();
      const label = process.platform === "darwin" ? "⌥L" : "Alt+L";
      assert.equal(
        items.find((item) => item.command === "diagnostics:toggle").keyBindingLabel,
        undefined,
      );
      assert.equal(
        items.find((item) => item.command === "diagnostics:toggle-focus").keyBindingLabel,
        label,
      );
      assert.equal(
        items.find((item) => item.command === "diagnostics:next").keyBindingLabel,
        process.platform === "darwin" ? "⌥'" : "Alt+'",
      );
      assert.equal(
        items.find((item) => item.command === "diagnostics:previous").keyBindingLabel,
        process.platform === "darwin" ? "⌥;" : "Alt+;",
      );
      const popup = lumine.contextMenu.show(tile, items);
      try {
        assert.equal(
          popup.rootList.items.find((item) => item.template.command === "diagnostics:toggle-focus")
            .keystrokeElement.textContent,
          label,
        );
        assert.equal(
          popup.rootList.items.find((item) => item.template.command === "diagnostics:toggle")
            .keystrokeElement.textContent,
          "",
        );
      } finally {
        popup.close();
      }
      cursorEditor = null;
      lumine.packages
        .getActivePackage("diagnostics")
        .mainModule.provideLinterUI()
        .didChangeActiveItem();
      assert.equal(
        menu().find((item) => item.command === "diagnostics:next").keyBindingLabel,
        process.platform === "darwin" ? "⌥'" : "Alt+'",
      );
      const button = document.createElement("button");
      lumine.workspace.getElement().appendChild(button);
      try {
        button.focus();
        assert.equal(
          menu().find((item) => item.command === "diagnostics:next").keyBindingLabel,
          undefined,
        );
      } finally {
        button.remove();
      }
    } finally {
      keys.dispose();
    }
  });
  it("dispatches popular gestures through menu commands without right-button effects", (testContext) => {
    const dispatch = testContext.mock.method(lumine.commands, "dispatch", () => {});
    tile.dispatchEvent(new MouseEvent("mouseup", { button: 2, bubbles: true }));
    tile.dispatchEvent(new MouseEvent("mouseup", { button: 2, ctrlKey: true, bubbles: true }));
    tile.dispatchEvent(new MouseEvent("mouseup", { button: 0 }));
    tile.dispatchEvent(new MouseEvent("mouseup", { button: 1 }));
    tile.dispatchEvent(new MouseEvent("auxclick", { button: 2 }));
    lumine.contextMenu.templateForElement(tile);
    assert.equal(dispatch.mock.callCount(), 0);
    tile.dispatchEvent(new MouseEvent("click", { button: 0 }));
    const press = new MouseEvent("mousedown", { button: 1, cancelable: true });
    tile.dispatchEvent(press);
    assert.equal(press.defaultPrevented, true);
    tile.dispatchEvent(new MouseEvent("auxclick", { button: 1 }));
    tile.dispatchEvent(new MouseEvent("click", { button: 0, metaKey: true }));
    tile.dispatchEvent(new MouseEvent("click", { button: 0, shiftKey: true }));
    assert.deepEqual(globalThis.callArgs(dispatch), [
      [tile, "diagnostics:toggle"],
      [tile, "diagnostics:project-mode"],
      [tile, "diagnostics:next"],
      [tile, "diagnostics:previous"],
    ]);
  });
  it("disposes menus and retained mouse listeners", async (testContext) => {
    await lumine.packages.deactivatePackage("diagnostics");
    const dispatch = testContext.mock.method(lumine.commands, "dispatch", () => {});
    tile.dispatchEvent(new MouseEvent("click", { button: 0 }));
    tile.dispatchEvent(new MouseEvent("auxclick", { button: 1 }));
    assert.equal(dispatch.mock.callCount(), 0);
    assert.deepEqual(lumine.contextMenu.templateForElement(tile), []);
  });

  it("dispatches its own actions through the connected backend and disables them on detach", async (testContext) => {
    const next = testContext.mock.method(hub, "nextMessage", () => {});
    const previous = testContext.mock.method(hub, "previousMessage", () => {});
    const clear = testContext.mock.method(hub, "clearMessages", () => {});
    const commands = ["diagnostics:next", "diagnostics:previous", "diagnostics:clear"];
    for (const command of commands) {
      assert.equal(lumine.commands.canDispatch(tile, command), false);
    }
    messages = [{ severity: "warning", excerpt: "warning" }];
    main.provideLinterUI().render({ messages });
    for (const command of commands) {
      assert.equal(lumine.commands.canDispatch(tile, command), true);
      await lumine.commands.dispatch(tile, command);
    }
    assert.equal(next.mock.callCount(), 1);
    assert.equal(previous.mock.callCount(), 1);
    assert.equal(clear.mock.callCount(), 1);

    main.provideLinterUI().dispose();
    for (const command of commands) {
      assert.equal(lumine.commands.canDispatch(tile, command), false);
    }
  });

  it("opens the project view repeatedly without toggling an already visible panel closed", async () => {
    const provider = main.provideLinterUI();
    await provider.showProjectView();
    const panel = main.deserializePanel();
    assert.equal(panel.getTitle(), "Diagnostics");
    assert.equal(panel.pkg.viewMode, "project");
    assert.ok(lumine.workspace.paneForItem(panel));
    assert.equal(lumine.workspace.getBottomDock().isVisible(), true);

    await provider.showProjectView();
    assert.equal(main.deserializePanel(), panel);
    assert.equal(lumine.workspace.getBottomDock().isVisible(), true);
  });
});
