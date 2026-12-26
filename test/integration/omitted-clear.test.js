const { describe, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Disposable } = require("lumine");
const { fakeHub } = require("../../spec/fake-hub");

describe("Clearing omitted diagnostics through linter.ui", () => {
  let subscription, popup;

  afterEach(async () => {
    popup?.close();
    subscription?.dispose();
    await lumine.packages.deactivatePackage("diagnostics");
  });

  it("keeps the clear command, open menu and panel in sync with omission-only reports", async () => {
    const workspace = lumine.workspace.getElement();
    globalThis.attachToDOM(workspace);
    await lumine.packages.activatePackage("status-bar");
    await lumine.packages.activatePackage("diagnostics");
    const editor = await lumine.workspace.open();
    const target = editor.getElement();

    let ui;
    let projectOmitted = 0;
    let currentOmitted = 0;
    const publish = (project, current) => {
      projectOmitted = project;
      currentOmitted = current;
      ui.didChangeOmittedCount();
    };
    const hub = {
      ...fakeHub({ editor: () => editor }),
      getOmittedCount: () => projectOmitted,
      getCurrentOmittedCount: () => currentOmitted,
      clearMessages: () => publish(0, 0),
    };
    subscription = lumine.packages.serviceHub.consume("linter.ui", "^1.0.0", (provider) => {
      ui = provider;
      ui.attach(hub);
      return new Disposable(() => ui.dispose());
    });

    const panel = await lumine.workspace.open("lumine://diagnostics");
    const tile = workspace.querySelector(".diagnostics-status");
    const focus = { focusTarget: target };
    const template = lumine.contextMenu.templateForEvent({ target: tile }, focus);
    popup = lumine.contextMenu.show(tile, template, focus);
    const menuItem = popup.rootList.items.find(
      (item) => item.template.command === "diagnostics:clear",
    );
    const clearButton = () => panel.element.querySelector(".diagnostics-clear");
    const notice = () => panel.element.querySelector(".diagnostics-omitted");
    const expectAvailability = (enabled) => {
      assert.equal(lumine.commands.canDispatch(target, "diagnostics:clear"), enabled);
      assert.equal(menuItem.element.hasAttribute("aria-disabled"), !enabled);
      assert.equal(clearButton().disabled, !enabled);
    };
    const repaint = async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      await panel.update();
    };

    expectAvailability(false);

    // The clear action applies to the whole project, even in active-file mode.
    publish(7, 0);
    await repaint();
    assert.equal(notice(), null);
    expectAvailability(true);

    // The provider can also remove its last omission without publishing rows.
    publish(0, 0);
    await repaint();
    expectAvailability(false);

    publish(7, 7);
    await repaint();
    assert.equal(notice().textContent, "7 diagnostics omitted by report limits");
    expectAvailability(true);
    await lumine.commands.dispatch(target, "diagnostics:clear");
    await repaint();
    assert.ok(hub.getOmittedCount() === 0);
    assert.equal(notice(), null);
    expectAvailability(false);
  });
});
