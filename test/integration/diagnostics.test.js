const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Diagnostics } = require("../../lib/diagnostics");
const { Front } = require("../../lib/front");
const { normalize, fakeHub } = require("../../spec/fake-hub");
const path = require("node:path");
const { ipcRenderer } = require("electron");
const { Range } = require("lumine");

// The panel header, the severity filter and the severity sort are all driven by
// the severity vocabulary the hub hands over. These specs pin the
// generalization, and the two ways an unknown severity used to break the panel:
// a blank cell and a NaN sort.
describe("lib/diagnostics", () => {
  let panel;
  let front;
  let messages;
  let cursorEditor;

  const message = (severity, row = 0) => ({
    severity,
    excerpt: `${severity} at ${row}`,
    linterName: "spec",
    location: {
      file: "/a.js",
      position: [
        [row, 0],
        [row, 1],
      ],
    },
  });

  const rowsInOrder = () =>
    Array.from(panel.element.querySelectorAll(".diagnostics-row")).map(
      (row) => row.querySelector(".diagnostics-severity")?.textContent,
    );
  const altClick = (target) =>
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true }));

  // The real front end against a stand-in hub: the seam under test is the panel
  // against the front end, and the front end is thin enough that stubbing it
  // would only pin a fiction.
  beforeEach(async () => {
    lumine.config.set("diagnostics.defaultSortMethod", "severity");
    messages = [];
    cursorEditor = null;
    front = new Front();
    front.attach(fakeHub({ messages: () => messages, editor: () => cursorEditor }));
    panel = new Diagnostics(front);
    front.panel = panel;
    globalThis.attachToDOM(panel.element);
    await panel.update();
  });

  afterEach(async () => {
    await panel.destroy?.();
    front.dispose();
  });

  const publish = async (severities) => {
    messages = normalize(severities.map((severity, index) => message(severity, index)));
    front.render({ messages });
    await panel.update();
  };

  it("deletes only a diagnostic pressed and released on the same live row", async (t) => {
    await publish(["error", "warning"]);
    const remove = t.mock.method(front, "deleteMessage", () => {});
    const [first, second] = panel.element.querySelectorAll(".diagnostics-row");
    const middle = (target, type) => {
      const event = new MouseEvent(type, { button: 1, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event;
    };

    middle(first, "mouseup");
    middle(first, "mousedown");
    middle(second, "mouseup");
    middle(first.parentElement, "auxclick");
    middle(first, "mouseup");
    middle(first, "mousedown");
    middle(document.body, "mouseup");
    middle(first, "mouseup");
    middle(first, "mousedown");
    first.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }));
    middle(first, "mouseup");
    middle(first, "auxclick");
    assert.equal(remove.mock.callCount(), 0);

    assert.equal(middle(first.firstChild, "mousedown").defaultPrevented, true);
    middle(first.lastChild, "mouseup");
    middle(first, "auxclick");
    assert.deepEqual(globalThis.callArgs(remove), [[messages[0]]]);

    middle(second, "mousedown");
    const replacement = { ...messages[1], excerpt: "replacement" };
    messages = [messages[0], replacement];
    front.render({ messages });
    middle(second, "mouseup");
    middle(second, "auxclick");
    await panel.update();
    const current = panel.element.querySelectorAll(".diagnostics-row")[1];
    assert.equal(second.isConnected, false);
    middle(current, "mouseup");
    middle(current, "auxclick");
    assert.equal(remove.mock.callCount(), 1);
    middle(current, "mousedown");
    replacement.excerpt = "updated in place";
    front.render({ messages });
    await panel.update();
    assert.equal(panel.element.querySelectorAll(".diagnostics-row")[1], current);
    middle(current, "mouseup");
    middle(current, "auxclick");
    assert.equal(remove.mock.callCount(), 1);
  });

  it("orders distinct files once for project position sorting and retains line order", async (t) => {
    front.setViewMode("project");
    const sort = t.mock.fn(async (files) => files.toSorted().reverse());
    front.sorting = { current: { sortProjectPaths: sort } };
    const findings = [message("error", 3), message("warning", 1), message("info", 0)];
    findings[2].location.file = "/z.js";
    messages = normalize(findings);
    front.render({ messages });
    await panel.update();
    assert.equal(sort.mock.callCount(), 0);
    panel.setSortMethod("position");
    await conditionPromise(() => panel._visibleMessages()[0] === messages[2]);
    assert.deepEqual(panel._visibleMessages(), [messages[2], messages[1], messages[0]]);
    assert.equal(sort.mock.calls[0].arguments[0].length, 2);
    panel.setSortMethod("position");
    await panel.update();
    assert.deepEqual(panel._visibleMessages(), [messages[0], messages[1], messages[2]]);
    assert.equal(sort.mock.callCount(), 1);
  });

  it("reuses a pending file order but retires it when the set of paths changes", async (t) => {
    front.setViewMode("project");
    const gate = Promise.withResolvers();
    const sort = t.mock.fn(() => gate.promise);
    front.sorting = { current: { sortProjectPaths: sort } };
    panel.sortMethod = "position";
    const findings = [message("error", 3), message("warning", 1)];
    findings[1].location.file = "/b.js";
    messages = normalize(findings);
    front.render({ messages });
    await panel.update();
    panel.setSortMethod("position");
    await panel.update();
    assert.equal(sort.mock.callCount(), 1);
    const signal = sort.mock.calls[0].arguments[1].signal;
    messages = messages.slice(1);
    front.render({ messages });
    await panel.update();
    assert.equal(signal.aborted, true);
    gate.resolve(["/b.js", "/a.js"]);
    await Promise.resolve();
    assert.deepEqual(panel._visibleMessages(), messages);
  });

  it("keeps the panel in the bottom dock", () => {
    assert.equal(panel.getDefaultLocation(), "bottom");
    assert.deepEqual(panel.getAllowedLocations(), ["bottom"]);
  });

  it("reads project roots once per render and respects directory boundaries", async (t) => {
    const root = path.resolve("app");
    const sibling = path.resolve("app2");
    const paths = t.mock.method(lumine.project, "getPaths", () => [root, sibling]);
    front.setViewMode("project");
    messages = normalize(
      Array.from({ length: 50 }, (_, row) => {
        const finding = message("warning", row);
        finding.location.file = path.join(sibling, "lib", "other.js");
        return finding;
      }),
    );
    front.render({ messages });
    await panel.update();
    assert.equal(
      panel.element.querySelector(".diagnostics-file-path").textContent,
      "app2/lib/other.js",
    );
    paths.mock.resetCalls();
    panel.render();
    assert.equal(paths.mock.callCount(), 1);
  });

  it("ignores documentation and log links from a row withdrawn before the next patch", async (t) => {
    const open = t.mock.method(lumine.workspace, "open", async () => {});
    const external = t.mock.method(lumine.shell, "openExternal", async () => {});
    messages = normalize([
      {
        ...message("warning"),
        url: "https://example.test/docs",
        reference: { file: path.resolve("output.log"), position: [2, 1] },
      },
    ]);
    front.render({ messages });
    await panel.update();
    const help = panel.element.querySelector(".diagnostics-more-info");
    const log = panel.element.querySelector(".diagnostics-log-ref");
    messages = [];
    front.render({ messages });
    help.click();
    log.click();
    assert.equal(open.mock.callCount(), 0);
    assert.equal(external.mock.callCount(), 0);
  });

  describe("the empty body", () => {
    const emptyMessage = () =>
      panel.element.querySelector(".panel-empty-state .background-message li")?.textContent;

    it("keeps the header and replaces the empty body as diagnostics arrive and clear", async () => {
      const header = panel.element.querySelector("thead");
      assert.equal(emptyMessage(), "No diagnostics in the active file");
      assert.equal(header.contains(panel.element.querySelector(".panel-empty-state")), false);

      await publish(["warning"]);
      assert.equal(emptyMessage(), undefined);
      assert.deepEqual(rowsInOrder(), ["Warning"]);

      await publish([]);
      assert.equal(emptyMessage(), "No diagnostics in the active file");
      assert.equal(panel.element.querySelector("thead"), header);
      assert.equal(header.querySelector(".data-table-sort").disabled, false);
    });

    it("distinguishes filtered messages from a scope that has no diagnostics", async () => {
      await publish(["warning"]);
      panel.toggleVisibility("warning");
      await panel.update();
      assert.equal(emptyMessage(), "No diagnostics match the selected filters");

      panel.toggleVisibility("warning");
      await panel.update();
      assert.equal(emptyMessage(), undefined);

      front.hub.getCurrentMessages = () => [];
      await panel.update();
      assert.equal(emptyMessage(), "No diagnostics in the active file");
      front.setViewMode("project");
      await panel.update();
      assert.equal(emptyMessage(), undefined);

      await publish([]);
      assert.equal(emptyMessage(), "No diagnostics in the project");
    });

    it("reports omissions for the selected scope without adding a diagnostic row", async () => {
      const notice = () => panel.element.querySelector(".diagnostics-omitted")?.textContent;
      front.hub.getOmittedCount = () => 27;
      front.hub.getCurrentOmittedCount = () => 1;
      await panel.update();
      assert.equal(emptyMessage(), "No diagnostics were retained");
      assert.equal(notice(), "1 diagnostic omitted by report limits");
      assert.deepEqual(rowsInOrder(), []);

      front.setViewMode("project");
      await publish(["warning"]);
      assert.equal(notice(), "27 diagnostics omitted by report limits");
      assert.deepEqual(rowsInOrder(), ["Warning"]);

      front.hub.getOmittedCount = () => 0;
      await panel.update();
      assert.equal(notice(), undefined);
    });

    it("does not mistake an off-screen render window for an empty diagnostic set", async () => {
      await publish(["error"]);
      panel.element.style.display = "none";
      await panel.update();
      assert.deepEqual(rowsInOrder(), []);
      assert.equal(emptyMessage(), undefined);

      panel.element.style.display = "";
      await panel.update();
      assert.deepEqual(rowsInOrder(), ["Error"]);
      assert.equal(emptyMessage(), undefined);
    });
  });

  describe("the keyboard cursor", () => {
    const focusedRows = () => panel.element.querySelectorAll(".diagnostics-row.focused").length;
    const focusedText = () =>
      panel.element
        .querySelector(".diagnostics-row.focused .diagnostics-excerpt")
        ?.textContent.trim();

    it("does not exist until the first arrow press, entering from the ends", async () => {
      await publish(["error", "warning", "info"]);
      assert.equal(focusedRows(), 0);

      panel._moveFocus(-1);
      await panel.update();
      assert.equal(focusedText(), "info at 2");

      panel._setFocusedMessage(null);
      panel._moveFocus(1);
      await panel.update();
      assert.equal(focusedText(), "error at 0");
    });

    it("tracks the message itself through a refresh, and dies with it", async () => {
      await publish(["error", "warning", "info"]);
      panel._moveFocus(1);
      await panel.update();
      const focused = panel._focusedMessage;
      assert.equal(focused.excerpt, "error at 0");

      // A refresh that keeps the message keeps the cursor on it.
      messages = [messages[1], messages[0]];
      await panel.update();
      assert.equal(panel._focusedMessage, focused);
      assert.equal(focusedText(), "error at 0");

      // One that drops the message drops the cursor's row with it.
      messages = messages.filter((candidate) => candidate !== focused);
      await panel.update();
      assert.equal(focusedRows(), 0);
    });

    it("confirm needs a cursor, reveals the message, and drops the cursor", async () => {
      const revealed = [];
      front.revealMessage = (message) => revealed.push(message.excerpt);
      await publish(["error", "warning"]);

      panel._confirmFocused();
      assert.deepEqual(revealed, []);

      panel._moveFocus(1);
      panel._confirmFocused();
      await panel.update();
      assert.deepEqual(revealed, ["error at 0"]);
      assert.equal(focusedRows(), 0);
    });

    it("reveals the actual scrollport once when a focused row is confirmed without scrolling", async (t) => {
      await publish(["error", "warning"]);
      panel._setFocusedMessage(messages[0]);
      await panel.update();
      const scrollport = panel._scrollContainer();
      const position = [scrollport.scrollTop, scrollport.scrollLeft];
      const reveal = t.mock.method(lumine.scrollbars, "reveal", () => {});
      const navigate = t.mock.method(front, "revealMessage", () => {});

      await lumine.commands.dispatch(panel.element, "core:confirm");
      await panel.update();

      assert.deepEqual(globalThis.callArgs(navigate), [[messages[0]]]);
      assert.deepEqual(globalThis.callArgs(reveal), [[scrollport]]);
      assert.deepEqual([scrollport.scrollTop, scrollport.scrollLeft], position);
    });

    it("does not reveal for an unfocused confirmation, a table header, or sorting", async (t) => {
      await publish(["error", "warning"]);
      const reveal = t.mock.method(lumine.scrollbars, "reveal", () => {});
      const navigate = t.mock.method(front, "revealMessage", () => {});

      await lumine.commands.dispatch(panel.element, "core:confirm");
      panel._setFocusedMessage(messages[0]);
      await panel.update();
      const header = panel.element.querySelector(".data-table-sort");
      await lumine.commands.dispatch(header, "core:confirm");
      header.click();
      await panel.update();

      assert.equal(navigate.mock.callCount(), 0);
      assert.equal(reveal.mock.callCount(), 0);
    });

    it("leaving the panel drops the cursor", async () => {
      await publish(["error", "warning"]);
      panel._moveFocus(1);
      await panel.update();
      assert.equal(focusedRows(), 1);

      panel.element.dispatchEvent(new FocusEvent("focusout", { relatedTarget: null }));
      await panel.update();
      assert.equal(focusedRows(), 0);
    });

    it("keeps focus on the latest object for an unchanged diagnostic key", async (t) => {
      await publish(["error", "warning"]);
      panel._setFocusedMessage(messages[0]);
      await panel.update();
      const original = messages[0];
      const replacement = { ...original, description: "latest details" };
      messages = [replacement, messages[1]];
      front.render({ added: [], removed: [], updated: [replacement], messages });
      await panel.update();

      assert.equal(panel._focusedMessage, replacement);
      assert.equal(focusedText(), original.excerpt);
      assert.equal(
        panel.element.querySelector(".diagnostics-row.focused .diagnostics-detail").textContent,
        "latest details",
      );
      const reveal = t.mock.method(front, "revealMessage", () => {});
      panel._confirmFocused();
      assert.deepEqual(globalThis.callArgs(reveal), [[replacement]]);
    });

    it("drops keyboard focus when its message is filtered out", async (t) => {
      await publish(["error", "warning"]);
      panel._setFocusedMessage(messages[0]);
      await panel.update();

      panel.toggleVisibility("error");
      await panel.update();

      assert.equal(panel._focusedMessage, null);
      const reveal = t.mock.method(front, "revealMessage", () => {});
      panel._confirmFocused();
      assert.equal(reveal.mock.callCount(), 0);
    });
  });

  describe("the indexed cursor highlight", () => {
    let editor;

    beforeEach(async () => {
      editor = await lumine.workspace.open();
      editor.setText("a\nb\nc\n");
      editor.setCursorBufferPosition([1, 0]);
      cursorEditor = editor;
    });

    afterEach(() => editor.destroy());

    const currentMessage = () => panel._currentMessage();

    it("skips empty list geometry when revealing the dock and changing editors", async (t) => {
      globalThis.attachToDOM(lumine.workspace.getElement());
      panel.element.remove();
      await panel.toggle();
      const dock = lumine.workspace.paneContainerForItem(panel);
      dock.hide();
      await panel.update();
      const height = t.mock.getter(panel._scrollContainer(), "clientHeight");
      const measure = t.mock.method(panel, "_measureRowHeight");
      dock.show();
      front.setEditor();
      await panel.update();
      panel._onScroll();
      assert.ok(panel._isOnScreen());
      assert.equal(height.mock.callCount(), 0);
      assert.equal(measure.mock.callCount(), 0);

      await publish(["warning"]);
      assert.deepEqual(rowsInOrder(), ["Warning"]);
      assert.ok(panel._rowHeight > 0);
    });

    it("does not read other diagnostic ranges during a cursor update", async (t) => {
      messages = normalize(Array.from({ length: 2000 }, (_, row) => message("warning", row)));
      const target = messages[1];
      const returnValue = [target];
      const query = t.mock.fn(() => returnValue);
      front.hub.getMessagesAtPosition = query;
      const reads = messages.map((entry) => {
        const read = t.mock.fn(() => {
          throw new Error("range scanned");
        });
        Object.defineProperty(entry.location, "displayRange", { get: read });
        return read;
      });
      front.setEditor();
      front.render({ messages });
      await panel.update();
      query.mock.resetCalls();

      panel._updateCurrentRowHighlight();

      assert.deepEqual(globalThis.callArgs(query), [[editor, editor.getCursorBufferPosition()]]);
      assert.equal(
        reads.every((read) => read.mock.callCount() === 0),
        true,
      );
      assert.equal(currentMessage(), target);
    });

    it("takes the first visible candidate in the selected sort order", async () => {
      messages = normalize([message("warning", 1), message("error", 1)]);
      const [warning, error] = messages;
      front.hub.getMessagesAtPosition = () => [warning, error];
      front.setEditor();
      front.render({ messages });
      await panel.update();
      assert.equal(currentMessage(), error);

      panel.setSortMethod("severity");
      await panel.update();
      assert.equal(currentMessage(), warning);

      panel.toggleVisibility("warning");
      await panel.update();
      assert.equal(currentMessage(), error);
      panel.toggleVisibility("error");
      await panel.update();
      assert.equal(currentMessage(), null);
    });

    it("highlights only the queried editor's candidate in project mode", async () => {
      const own = message("warning", 1);
      const foreign = message("error", 1);
      foreign.location.file = "/b.js";
      messages = normalize([foreign, own]);
      front.hub.getCurrentMessages = () => [own];
      front.hub.getMessagesAtPosition = () => [own];
      front.setEditor();
      front.render({ messages });
      front.setViewMode("project");
      await panel.update();

      assert.equal(currentMessage(), own);
      assert.equal(panel._currentRowIndex, 1);
    });

    it("moves only the project highlight when the active editor changes", async (t) => {
      const other = await lumine.workspace.open();
      try {
        messages = normalize([message("warning", 1), message("error", 0)]);
        front.hub.getMessagesAtPosition = (active) => [messages[active === editor ? 0 : 1]];
        front.setEditor();
        front.render({ messages });
        front.setViewMode("project");
        await panel.update();
        const row = () => panel.element.querySelector(".diagnostics-row.current");
        assert.equal(row().diagnosticMessage, messages[0]);
        const render = t.mock.method(panel, "render");
        cursorEditor = other;
        front.setEditor();
        await globalThis.waitForFrames(() => row()?.diagnosticMessage === messages[1]);
        cursorEditor = editor;
        front.setEditor();
        await globalThis.waitForFrames(() => row()?.diagnosticMessage === messages[0]);
        assert.equal(render.mock.callCount(), 0);

        front.hub.getOmittedCount = () => 3;
        front.scheduleOmissionUpdate();
        cursorEditor = other;
        front.setEditor();
        await globalThis.waitForFrames(() => panel.element.querySelector(".diagnostics-omitted"));
        assert.ok(panel.element.textContent.includes("3 diagnostics omitted"));
      } finally {
        other.destroy();
      }
    });

    it("accepts an empty indexed result without falling back to range scans", async (t) => {
      messages = normalize([message("warning", 1)]);
      front.hub.getMessagesAtPosition = () => [];
      const range = t.mock.fn(() => {
        throw new Error("fallback scanned");
      });
      Object.defineProperty(messages[0].location, "displayRange", { get: range });
      front.setEditor();
      front.render({ messages });
      await panel.update();

      assert.equal(currentMessage(), null);
      assert.equal(range.mock.callCount(), 0);
    });

    it("uses the original current-file fallback when the hub has no index", async () => {
      const own = message("warning", 1);
      const foreign = message("error", 1);
      foreign.location.file = "/b.js";
      messages = normalize([foreign, own]);
      front.hub.getCurrentMessages = () => [own];
      front.setEditor();
      front.render({ messages });
      front.setViewMode("project");
      await panel.update();

      assert.equal(currentMessage(), own);
    });
  });

  describe("the filter header", () => {
    it("renders one checkbox per severity, in precedence order, all checked", () => {
      const labels = Array.from(panel.element.querySelectorAll(".input-label"));
      assert.deepEqual(
        labels.map((label) => label.className),
        ["input-label error", "input-label warning", "input-label info", "input-label hint"],
      );
      assert.equal(
        labels.every((label) => label.querySelector("input").checked),
        true,
      );
      assert.equal(lumine.tooltips.findTooltips(labels[3])[0].getTitle(), "Toggle Hint messages");
      assert.equal(labels[3].title, "");
      assert.equal(
        labels[3].querySelector("input").getAttribute("aria-label"),
        "Toggle Hint messages",
      );
    });

    it("reuses native header tooltips through updates and disposes removed controls and the panel", async () => {
      const navigation = panel.element.querySelector(".diagnostics-navigation");
      const [tooltip] = lumine.tooltips.findTooltips(navigation);
      assert.equal(tooltip.getTitle(), "Previous Diagnostic");
      await publish(["warning", "error"]);
      await panel.update();
      assert.deepEqual(lumine.tooltips.findTooltips(navigation), [tooltip]);

      const filters = Array.from(panel.element.querySelectorAll(".input-label"));
      const removed = filters.at(-1);
      const hub = fakeHub({ messages: () => messages });
      hub.getSeverities = () => front.severities.records.slice(0, -1);
      front.attach(hub);
      await panel.update();
      assert.deepEqual(lumine.tooltips.findTooltips(removed), []);
      assert.deepEqual(lumine.tooltips.findTooltips(navigation), [tooltip]);

      await panel.destroy();
      assert.deepEqual(lumine.tooltips.findTooltips(navigation), []);
      panel = {};
    });

    it("hides only the severity that was toggled off", async () => {
      await publish(["error", "hint", "warning"]);
      assert.equal(rowsInOrder().length, 3);

      panel.toggleVisibility("hint");
      await panel.update();
      assert.deepEqual(rowsInOrder(), ["Error", "Warning"]);

      panel.toggleVisibility("hint");
      await panel.update();
      assert.equal(rowsInOrder().length, 3);
    });

    it("shows everything by default", () => {
      assert.equal(panel.hiddenSeverities.size, 0);
      assert.equal(panel.isSeverityVisible("hint"), true);
      assert.equal(panel.isSeverityVisible("boom"), true);
    });
  });

  describe("the severity sort", () => {
    it("orders error, warning, info, hint", async () => {
      await publish(["hint", "info", "error", "warning"]);
      assert.deepEqual(rowsInOrder(), ["Error", "Warning", "Info", "Hint"]);
    });

    // The severityOrder literal this replaced produced NaN for an unknown
    // severity, which silently scrambled the whole table.
    it("puts an unknown severity last instead of scrambling the order", async () => {
      await publish(["boom", "hint", "error"]);
      assert.deepEqual(rowsInOrder(), ["Error", "Hint", "boom"]);
    });
  });

  describe("the sortable table headers", () => {
    const headers = () => Array.from(panel.element.querySelectorAll("thead th"));

    it("exposes the active direction and sorts a new column ascending first", async () => {
      await publish(["warning", "error"]);
      assert.deepEqual(
        headers().map((header) => header.getAttribute("scope")),
        ["col", "col", "col", "col"],
      );
      assert.deepEqual(
        headers().map((header) => header.getAttribute("aria-sort")),
        ["ascending", "none", "none", null],
      );

      const position = headers()[2].querySelector("button");
      position.click();
      await panel.update();
      assert.equal(headers()[2].getAttribute("aria-sort"), "ascending");
      assert.deepEqual(rowsInOrder(), ["Warning", "Error"]);
      position.click();
      await panel.update();
      assert.equal(headers()[2].getAttribute("aria-sort"), "descending");
      assert.deepEqual(rowsInOrder(), ["Error", "Warning"]);
      assert.equal(headers()[0].getAttribute("aria-sort"), "none");
      assert.equal(headers()[3].querySelector(".data-table-sort"), null);
    });

    it("keeps header commands from confirming or cancelling a diagnostic row", async (t) => {
      await publish(["warning", "error"]);
      panel._moveFocus(1);
      await panel.update();
      const button = headers()[0].querySelector("button");
      const confirm = t.mock.method(panel, "_confirmFocused", () => {});
      const cancel = t.mock.method(panel, "_cancelFocus", () => {});

      lumine.commands.dispatch(button, "core:confirm");
      lumine.commands.dispatch(button, "core:cancel");
      assert.equal(confirm.mock.callCount(), 0);
      assert.equal(cancel.mock.callCount(), 0);

      lumine.commands.dispatch(panel.element, "core:confirm");
      lumine.commands.dispatch(panel.element, "core:cancel");
      assert.equal(confirm.mock.callCount(), 1);
      assert.equal(cancel.mock.callCount(), 1);
    });

    globalThis.itWithDocumentFocus(
      "sorts with native Enter and keeps focus on the header",
      async (t) => {
        const bindings = [
          lumine.keymaps.add(
            "diagnostics-sort-core-spec",
            lumine.keymaps.readKeymap(
              path.join(lumine.application.getResourcePath(), "keymaps", "base.json"),
            ),
          ),
          lumine.keymaps.add(
            "diagnostics-sort-panel-spec",
            lumine.keymaps.readKeymap(require.resolve("../../keymaps/main.jsonc")),
          ),
        ];
        try {
          await publish(["warning", "error"]);
          const button = headers()[2].querySelector("button");
          const confirm = t.mock.method(panel, "_confirmFocused", () => {});
          button.focus();

          for (const type of ["keyDown", "char", "keyUp"]) {
            await ipcRenderer.invoke("lumine:window", "sendInputEvent", {
              type,
              keyCode: "Enter",
            });
          }
          await conditionPromise(() => headers()[2].getAttribute("aria-sort") === "ascending");

          assert.deepEqual(rowsInOrder(), ["Warning", "Error"]);
          assert.equal(document.activeElement, button);
          assert.equal(confirm.mock.callCount(), 0);
        } finally {
          bindings.forEach((binding) => binding.dispose());
        }
      },
    );
  });

  describe("the description cell", () => {
    const publishOne = async (overrides) => {
      messages = normalize([Object.assign(message("error"), overrides)]);
      front.render({ messages });
      await panel.update();
    };

    // Only microtasks separate the click from the re-render, so flushing them
    // and re-rendering is deterministic — no timer, no polling.
    const settle = async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
      await panel.update();
    };

    const cell = () => panel.element.querySelector(".diagnostics-description");
    const excerpt = () => cell().querySelector(".diagnostics-excerpt");
    const details = () => panel.element.querySelector(".diagnostics-message-details");
    const table = () => panel.element.querySelector(".diagnostics-table");
    const back = () => panel.element.querySelector("button.diagnostics-back-to-list");
    const projectPath = path.resolve("Long project directory with SOFiSTiK files");
    const mainFile = path.join(projectPath, "[c] main.dat");
    const includeFile = path.join(projectPath, "includes", "loads.dat");
    const sofistikDiagnostic = () => ({
      linterName: "SOFiSTiK Language Server",
      location: {
        file: mainFile,
        position: new Range([1015, 0], [1015, 20]),
      },
      excerpt: "Cannot resolve preprocessor include mlc-train.",
      code: "G012",
      source: "sofistik-preprocessor",
      relatedInformation: [
        {
          message: "Original preprocessor source.",
          location: { file: mainFile, position: new Range([721, 0], [721, 18]) },
        },
        {
          message: "Preprocessor parameter definition.",
          location: { file: includeFile, position: new Range([20, 2], [20, 6]) },
        },
      ],
      description: `sofistik-preprocessor: G012\n\n${mainFile}:722:1: Original preprocessor source.\n${includeFile}:21:3: Preprocessor parameter definition.`,
    });

    it("keeps the diagnostic summary and its original source distinct from the row target", async (t) => {
      const open = t.mock.method(lumine.workspace, "open", async () => {});
      const reveal = t.mock.method(front, "revealMessage", () => {});
      const diagnostic = sofistikDiagnostic();
      await publishOne(diagnostic);

      assert.equal(excerpt().textContent.trim(), diagnostic.excerpt);
      assert.equal(cell().querySelector(".diagnostics-code").textContent, "G012");
      assert.equal(cell().querySelector(".diagnostics-detail-toggle"), null);
      assert.ok(!cell().textContent.includes(projectPath));
      assert.ok(
        panel.element.querySelector(".diagnostics-position").textContent.includes("1016:1"),
      );

      const origin = cell().querySelector("button.diagnostics-related-location");
      assert.equal(origin.textContent.trim(), "[c] main.dat:722:1");
      altClick(origin);
      await panel.update();
      assert.deepEqual(globalThis.callArgs(open), [
        [
          mainFile,
          {
            initialLine: 721,
            initialColumn: 0,
            pending: true,
          },
        ],
      ]);
      assert.equal(reveal.mock.callCount(), 0);
      assert.equal(details(), null);

      excerpt().click();
      assert.deepEqual(globalThis.callArgs(reveal), [[messages[0]]]);
    });

    it("copies Ruff details without serializing the open editor buffer", async (t) => {
      const editor = await lumine.workspace.open("example.py");
      try {
        const buffer = editor.getBuffer();
        const file = editor.getPath();
        const position = new Range([0, 9], [0, 36]);
        const copy = t.mock.method(lumine.clipboard, "write", () => {});
        await publishOne({
          linterName: "Ruff Language Server",
          severity: "warning",
          excerpt: "Unnecessary dict comprehension for iterable; use `dict.fromkeys` instead",
          code: "C420",
          source: "Ruff",
          location: { file, buffer, position },
        });

        await lumine.commands.dispatch(excerpt(), "diagnostics:copy-details");

        const details = JSON.parse(copy.mock.calls.at(-1).arguments[0]);
        assert.equal(details.code, "C420");
        assert.equal(details.location.file, file);
        assert.deepEqual(Range.fromObject(details.location.position), position);
        assert.equal(details.location.buffer, undefined);
        assert.equal(messages[0].location.buffer, buffer);
      } finally {
        editor.destroy();
      }
    });

    it("copies public fields without following provider objects or live markers", async (t) => {
      const diagnostic = sofistikDiagnostic();
      const copy = t.mock.method(lumine.clipboard, "write", () => {});
      diagnostic.extension = diagnostic;
      diagnostic.location.cell = 3;
      diagnostic.relatedInformation[0].location.owner = diagnostic;
      diagnostic.solutions = [
        { position: diagnostic.location.position, replaceWith: "fixed", owner: diagnostic },
      ];
      Object.defineProperty(diagnostic.location, "displayRange", {
        enumerable: true,
        get() {
          throw new Error("Copy read the live marker");
        },
      });
      await publishOne(diagnostic);
      await lumine.commands.dispatch(excerpt(), "diagnostics:copy-details");

      const result = JSON.parse(copy.mock.calls.at(-1).arguments[0]);
      assert.equal(result.location.cell, 3);
      assert.equal(result.relatedInformation[0].location.file, mainFile);
      assert.equal(result.solutions[0].replaceWith, "fixed");
      assert.equal(result.key, undefined);
      assert.equal(result.extension, undefined);
    });

    it("copies the same lazy description as text and in JSON", async (t) => {
      const description = t.mock.fn(async () => "long form");
      const copy = t.mock.method(lumine.clipboard, "write", () => {});
      await publishOne({ description, code: 0 });
      await lumine.commands.dispatch(excerpt(), "diagnostics:copy-details");
      const result = JSON.parse(copy.mock.calls.at(-1).arguments[0]);
      assert.equal(result.description, "long form");
      assert.equal(result.code, 0);
      await lumine.commands.dispatch(excerpt(), "diagnostics:copy-description");
      globalThis.assertCalledWith(copy, "error at 0\n\nlong form");
      assert.equal(description.mock.callCount(), 1);
    });

    it("keeps a newer copy when an earlier description arrives late", async (t) => {
      const pending = Promise.withResolvers();
      const copy = t.mock.method(lumine.clipboard, "write", () => {});
      await publishOne({ description: () => pending.promise });
      const first = lumine.commands.dispatch(excerpt(), "diagnostics:copy-details");
      await publishOne({ excerpt: "latest" });
      await lumine.commands.dispatch(excerpt(), "diagnostics:copy-description");
      pending.resolve("late");
      await first;
      assert.deepEqual(globalThis.callArgs(copy), [["latest"]]);
    });

    for (const command of ["copy-description", "copy-details"]) {
      it(`reports a rejected clipboard write from ${command}`, async (t) => {
        t.mock.method(lumine.clipboard, "write", async () => {
          throw new Error("Clipboard busy");
        });
        t.mock.method(lumine.notifications, "addWarning", () => {});
        await publishOne({});
        await lumine.commands.dispatch(excerpt(), `diagnostics:${command}`);
        assert.deepEqual(globalThis.callArgs(lumine.notifications.addWarning), [
          ["Unable to copy the diagnostic.", { detail: "Clipboard busy", persistent: true }],
        ]);
      });
    }

    it("opens full details from a row command and returns to the same table with Back", async (t) => {
      t.mock.method(lumine.project, "relativizePath", (file) => [
        projectPath,
        path.relative(projectPath, file),
      ]);
      const open = t.mock.method(lumine.workspace, "open", async () => {});
      const reveal = t.mock.method(front, "revealMessage", () => {});
      const diagnostic = sofistikDiagnostic();
      await publishOne(diagnostic);
      const list = table();
      await lumine.commands.dispatch(excerpt(), "diagnostics:open-details");
      await panel.update();

      const region = details();
      assert.equal(list.hidden, true);
      assert.equal(region.closest("tbody"), null);
      assert.ok(region.textContent.includes(diagnostic.excerpt));
      assert.ok(region.textContent.includes("Original preprocessor source."));
      assert.ok(region.textContent.includes("Preprocessor parameter definition."));
      assert.ok(!region.textContent.includes(projectPath));
      const related = Array.from(region.querySelectorAll("button.diagnostics-related-location"));
      assert.deepEqual(
        related.map((link) => link.textContent.trim().replaceAll("\\", "/")),
        ["[c] main.dat:722:1", "includes/loads.dat:21:3"],
      );
      related[1].click();
      assert.deepEqual(globalThis.callArgs(open), [
        [
          includeFile,
          {
            initialLine: 20,
            initialColumn: 2,
            pending: true,
          },
        ],
      ]);
      assert.equal(reveal.mock.callCount(), 0);

      assert.equal(back().getAttribute("aria-label"), "Back to diagnostics");
      back().click();
      await panel.update();
      assert.equal(details(), null);
      assert.equal(table(), list);
      assert.equal(list.hidden, false);
    });

    it("preserves provider prose and displays a URI-only related item as text", async () => {
      const description = "This include depends on the active template.\nUse a named template.";
      const uri = "untitled:generated.dat";
      await publishOne({
        code: "G012",
        description,
        relatedInformation: [{ message: "Generated source.", uri }],
      });

      altClick(excerpt());
      await panel.update();

      assert.equal(table().hidden, true);
      assert.equal(
        details().querySelector(".diagnostics-message-details-description").textContent,
        description,
      );
      const related = details().querySelector(".diagnostics-message-details-related li");
      assert.ok(related.textContent.includes("Generated source."));
      assert.ok(related.textContent.includes(uri));
      assert.equal(related.querySelector("a, button"), null);
    });

    it("renders zero as a structured diagnostic code", async () => {
      await publishOne({ code: 0 });
      assert.equal(cell().querySelector(".diagnostics-code").textContent, "0");
    });

    it("fits the SOFiSTiK excerpt and fills the dock with details until Back restores the row", async () => {
      const stylesheet = lumine.themes.requireStylesheet(require.resolve("../../styles/main.css"));
      try {
        panel.element.style.width = "700px";
        panel.element.style.height = "160px";
        await publishOne(sofistikDiagnostic());

        const rowHeight = cell().closest("tr").getBoundingClientRect().height;
        assert.ok(excerpt().clientWidth > 0);
        assert.ok(excerpt().scrollWidth <= excerpt().clientWidth);

        altClick(excerpt());
        await panel.update();

        assert.equal(table().getBoundingClientRect().height, 0);
        const panelBounds = panel.element.getBoundingClientRect();
        const detailsBounds = details().getBoundingClientRect();
        assert.ok(detailsBounds.height > panelBounds.height - rowHeight);
        assert.ok(detailsBounds.bottom <= panelBounds.bottom);

        back().click();
        await panel.update();
        assert.equal(cell().closest("tr").getBoundingClientRect().height, rowHeight);
        assert.equal(details(), null);
      } finally {
        stylesheet.dispose();
      }
    });

    it("renders the excerpt beside a string description", async () => {
      await publishOne({ description: "Ruff: F401" });
      assert.equal(cell().querySelector(".diagnostics-excerpt").textContent.trim(), "error at 0");
      const detail = cell().querySelector(".diagnostics-detail");
      assert.equal(detail.textContent, "Ruff: F401");
      assert.equal(detail.title, "Ruff: F401");
    });

    it("renders only the excerpt when the message has no long form", async () => {
      await publishOne({});
      assert.equal(cell().querySelector(".diagnostics-excerpt").textContent.trim(), "error at 0");
      assert.equal(cell().querySelector(".diagnostics-detail"), null);
      assert.equal(cell().querySelector(".diagnostics-more-info"), null);
    });

    it("resolves a lazy description on opening details and returns to the list with Escape", async () => {
      let calls = 0;
      await publishOne({
        description: () => {
          calls++;
          return Promise.resolve("the long form");
        },
      });
      assert.equal(calls, 0);
      assert.equal(cell().querySelector(".diagnostics-detail"), null);

      altClick(excerpt());
      await settle();

      assert.equal(calls, 1);
      assert.ok(details().textContent.includes("the long form"));

      await lumine.commands.dispatch(back(), "core:cancel");
      await panel.update();
      assert.equal(details(), null);
      assert.equal(table().hidden, false);
    });

    it("opens the message url externally instead of revealing the message", async (t) => {
      t.mock.method(lumine.shell, "openExternal", async () => {});
      const reveal = t.mock.method(front, "revealMessage", () => {});
      await publishOne({ url: "https://docs.astral.sh/ruff/rules/unused-import" });

      cell().querySelector(".diagnostics-more-info").click();

      globalThis.assertCalledWith(
        lumine.shell.openExternal,
        "https://docs.astral.sh/ruff/rules/unused-import",
      );
      assert.equal(reveal.mock.callCount(), 0);
    });

    it("does not render an unsupported provider URL", async () => {
      await publishOne({ url: "javascript:alert(1)" });

      assert.equal(cell().querySelector(".diagnostics-more-info"), null);
    });

    it("reports a failure to open provider documentation", async (t) => {
      const error = new Error("no browser");
      t.mock.method(lumine.shell, "openExternal", async () => {
        throw error;
      });
      t.mock.method(lumine.notifications, "addWarning", () => {});
      await publishOne({ url: "https://example.com/rule" });

      cell().querySelector(".diagnostics-more-info").click();
      await conditionPromise(() => lumine.notifications.addWarning.mock.callCount() > 0);

      globalThis.assertCalledWith(
        lumine.notifications.addWarning,
        "Unable to open the linter documentation.",
        { detail: error.message, persistent: true },
      );
    });
  });

  it("labels a row of unknown severity with its raw name, not undefined", async () => {
    await publish(["boom"]);
    const row = panel.element.querySelector(".diagnostics-row");
    assert.equal(row.classList.contains("unknown"), true);
    assert.equal(row.querySelector(".diagnostics-severity").textContent, "boom");
  });

  it("uses the command target regardless of the previous context click", async (t) => {
    await publish(["error", "warning"]);
    const [first, second] = panel.element.querySelectorAll(".diagnostics-excerpt");
    const copy = t.mock.method(lumine.clipboard, "write", () => {});
    first.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    await lumine.commands.dispatch(second, "diagnostics:copy-description");
    assert.deepEqual(globalThis.callArgs(copy), [["warning at 1"]]);
    copy.mock.resetCalls();
    await lumine.commands.dispatch(second, "diagnostics:copy-details");
    assert.equal(JSON.parse(copy.mock.calls.at(-1).arguments[0]).excerpt, "warning at 1");
    assert.equal(lumine.commands.canDispatch(panel.element, "diagnostics:copy-details"), false);
  });

  for (const reuseArray of [false, true]) {
    it(`retires a stale menu target after replacing a message in a ${reuseArray ? "reused" : "new"} array`, async (t) => {
      await publish(["error"]);
      const old = panel.element.querySelector(".diagnostics-row");
      const copy = t.mock.method(lumine.clipboard, "write", () => {});
      const replacement = { ...messages[0], description: "Replacement" };
      if (reuseArray) messages[0] = replacement;
      else messages = [replacement];
      front.render({ messages });

      for (const command of ["open-details", "copy-details", "copy-description"])
        assert.equal(lumine.commands.canDispatch(old, `diagnostics:${command}`), false);
      await panel.update();
      assert.equal(old.isConnected, false);
      assert.equal(lumine.commands.canDispatch(old, "diagnostics:copy-details"), false);
      const current = panel.element.querySelector(".diagnostics-row");
      await lumine.commands.dispatch(current, "diagnostics:copy-description");
      assert.deepEqual(globalThis.callArgs(copy), [["error at 0\n\nReplacement"]]);
    });
  }

  // The list renders only the rows the viewport can show. Everything outside
  // `render` addresses a row by its index in the visible list, so a row that is
  // not in the DOM still has to be findable, scrollable to and highlightable.
  describe("with more messages than fit on screen", () => {
    const TOTAL = 9300;

    const rows = () => Array.from(panel.element.querySelectorAll(".diagnostics-row"));
    const renderedIndices = () =>
      rows()
        .map((row) => parseInt(row.dataset.visibleIndex, 10))
        .sort((a, b) => a - b);
    const scrollContainer = () => panel.element.querySelector("tbody");

    let stylesheet;

    beforeEach(async () => {
      // These specs build the panel directly rather than activating the package,
      // so its stylesheet is not loaded — and without it the tbody has no
      // definite height, never scrolls, and the window is the whole list. The
      // row height and the scroll container are the subject here, so the real
      // rules have to be in the document.
      stylesheet = lumine.themes.requireStylesheet(require.resolve("../../styles/main.css"));
      // The panel is height:100% of whatever holds it, and the spec's wrapper
      // has no height to inherit.
      panel.element.style.height = "300px";
      messages = [];
      for (let i = 0; i < TOTAL; i++) {
        messages.push(message("error", i));
      }
      normalize(messages);
      front.render({ messages });
      await panel.update();
      // The first render measures a row and takes the real window.
      await panel.update();
    });

    afterEach(() => {
      stylesheet.dispose();
    });

    it("renders a small window rather than a row per message", () => {
      assert.ok(rows().length > 0);
      assert.ok(rows().length < 200);
    });

    it("deletes only the row owning both ends of a native middle click", async (t) => {
      const remove = t.mock.method(front, "deleteMessage", () => {});
      panel.element.style.cssText = "position:fixed;left:10px;top:10px;width:900px;height:300px";
      const [first, second] = rows();
      const send = async (type, target) => {
        const rect = target.getBoundingClientRect();
        const x = Math.round(rect.left + 40);
        const y = Math.round(rect.top + rect.height / 2);
        assert.ok(target.contains(document.elementFromPoint(x, y)));
        await ipcRenderer.invoke("lumine:window", "sendInputEvent", {
          type,
          x,
          y,
          globalX: x,
          globalY: y,
          button: "middle",
          clickCount: 1,
        });
      };
      await send("mouseDown", first);
      await send("mouseUp", second);
      await send("mouseDown", first);
      await send("mouseUp", first);
      await globalThis.waitForFrames(() => remove.mock.callCount() > 0);
      assert.deepEqual(globalThis.callArgs(remove), [[messages[0]]]);

      const down = t.mock.fn();
      first.addEventListener("mousedown", down, { once: true });
      await send("mouseDown", first);
      await globalThis.waitForFrames(() => down.mock.callCount() === 1);
      const original = messages[0];
      messages[0] = { ...original, description: "Replacement" };
      front.render({ messages });
      await panel.update();
      assert.equal(first.isConnected, false);
      await send("mouseUp", rows()[0]);
      await send("mouseDown", second);
      await send("mouseUp", second);
      await globalThis.waitForFrames(() => remove.mock.callCount() > 1);
      assert.deepEqual(globalThis.callArgs(remove), [[original], [messages[1]]]);
    });

    it("keeps the scroll height of the whole list", () => {
      const rowHeight = panel._rowHeight;
      assert.ok(rowHeight > 0);
      // scrollHeight rounds to pixels; spacers retain fractional row heights.
      // The header is not part of the scrolling area.
      assert.ok(Math.abs(scrollContainer().scrollHeight - TOTAL * rowHeight) < rowHeight);
    });

    it("measures fractional row heights without rounding every spacer", (t) => {
      panel._rowHeight = 0;
      const row = rows()[0];
      const bounds = row.getBoundingClientRect();
      const returnValue = { ...bounds, height: 25.375 };
      t.mock.method(row, "getBoundingClientRect", () => returnValue);

      assert.equal(panel._measureRowHeight(), 25.375);
    });

    it("rebuilds virtual spacers when the theme changes row height alone", async () => {
      const table = panel.element.querySelector("table");
      const previousHeight = panel._rowHeight;
      const height = previousHeight + 9;
      table.style.setProperty("--data-grid-row-height", `${height}px`);

      await conditionPromise(() => panel._rowHeight === height);
      await panel.update();

      assert.equal(rows()[0].getBoundingClientRect().height, height);
      assert.ok(Math.abs(scrollContainer().scrollHeight - TOTAL * height) < height);
      scrollContainer().scrollTop = 4000 * height;
      await panel.update();
      assert.ok(renderedIndices().includes(4000));
      assert.ok(rows().length < 200);
    });

    it("grows virtual rows with the UI font when the theme's minimum is smaller", async () => {
      const table = panel.element.querySelector("table");
      table.style.setProperty("--ui-font-size", "20px");
      table.style.setProperty("--ui-spacing", "10px");
      table.style.setProperty("--data-grid-row-height", "24px");

      await conditionPromise(() => panel._rowHeight >= 35);
      await panel.update();

      const row = rows()[0];
      const cell = row.querySelector("td");
      const height = row.getBoundingClientRect().height;
      assert.ok(height >= 35);
      assert.equal(getComputedStyle(cell).fontSize, "20px");
      assert.ok(cell.scrollHeight <= cell.clientHeight);
      assert.ok(Math.abs(scrollContainer().scrollHeight - TOTAL * height) < height);
      assert.ok(rows().length < 200);
    });

    it("keeps a render window inside a list that shrinks below its old scroll position", async () => {
      scrollContainer().scrollTop = 8000 * panel._rowHeight;
      await panel.update();
      messages = messages.slice(0, 103);
      front.render({ messages });
      await panel.update();
      await panel.update();

      assert.ok(panel._window.start < panel._window.end);
      assert.ok(panel._window.end <= messages.length);
      assert.ok(renderedIndices().includes(102));
      assert.ok(scrollContainer().scrollHeight < (messages.length + 1) * panel._rowHeight);
    });

    it("keeps a fast wheel-sized jump covered until the next render", () => {
      const container = scrollContainer();
      container.scrollTop = 800;
      const bounds = container.getBoundingClientRect();
      const rendered = rows();

      assert.ok(rendered[0].getBoundingClientRect().top <= bounds.top);
      assert.ok(rendered[rendered.length - 1].getBoundingClientRect().bottom >= bounds.bottom);
    });

    it("keeps every row one line high with long providers and block excerpts", async () => {
      panel.element.style.width = "600px";
      messages = normalize([
        message("warning"),
        {
          ...message("warning", 1),
          linterName: "Basedpyright Language Server",
          excerpt: "first paragraph\n\nsecond paragraph",
        },
      ]);
      front.render({ messages });
      await panel.update();

      const heights = rows().map((row) => row.getBoundingClientRect().height);
      assert.equal(heights[1], heights[0]);
      assert.ok(heights[0] < 35);
    });

    it("renders the rows around wherever it has been scrolled to", async () => {
      const rowHeight = panel._rowHeight;
      scrollContainer().scrollTop = 2000 * rowHeight;
      await panel.update();

      const indices = renderedIndices();
      assert.ok(indices[0] <= 2000);
      assert.ok(indices[indices.length - 1] >= 2000);
      assert.ok(indices.length < 200);
    });

    it("restores the virtual list scroll position after returning from details", async () => {
      const container = scrollContainer();
      container.scrollTop = 2000 * panel._rowHeight;
      await panel.update();
      const scrollTop = container.scrollTop;
      const selected = container.querySelector('[data-visible-index="2000"] .diagnostics-excerpt');
      altClick(selected);
      await panel.update();

      const details = panel.element.querySelector(".diagnostics-message-details");
      assert.ok(details.textContent.includes("error at 2000"));
      panel.element.querySelector("button.diagnostics-back-to-list").click();
      await panel.update();

      assert.equal(container.closest("table").hidden, false);
      assert.equal(container.scrollTop, scrollTop);
      assert.ok(renderedIndices().includes(2000));
      assert.ok(renderedIndices().length < 200);
    });

    it("keeps the scrolled project viewport across dock closure and background publications", async (t) => {
      globalThis.attachToDOM(lumine.workspace.getElement());
      panel.element.remove();
      front.setViewMode("project");
      await panel.toggle();
      const dock = lumine.workspace.paneContainerForItem(panel);
      const container = scrollContainer();
      container.scrollTop = 2000 * panel._rowHeight + 3;
      const top = container.scrollTop;
      assert.ok(top > 0);
      panel._onScroll();
      assert.ok(renderedIndices().includes(2000));

      dock.hide();
      await globalThis.waitForFrames(() => rows().length === 0);
      const render = t.mock.method(panel, "render");
      messages = messages.slice();
      messages[2000] = normalize([message("error", 2000)])[0];
      messages[2000].excerpt = "updated while hidden";
      front.render({ messages });
      await panel.update();
      const hiddenRenders = render.mock.callCount();

      dock.show();
      await globalThis.waitForFrames(() => rows().length > 0);
      assert.equal(container.scrollTop, top);
      assert.ok(renderedIndices().includes(2000));
      assert.equal(
        container
          .querySelector('[data-visible-index="2000"] .diagnostics-excerpt')
          .textContent.trim(),
        "updated while hidden",
      );
      assert.equal(hiddenRenders, 0);
    });

    it("restores the viewport when switching dock tabs and clamps it if the list shrinks", async () => {
      globalThis.attachToDOM(lumine.workspace.getElement());
      panel.element.remove();
      await panel.toggle();
      const pane = lumine.workspace.paneForItem(panel);
      const other = {
        element: document.createElement("div"),
        getTitle: () => "Another panel",
        getAllowedLocations: () => ["bottom"],
        canCopy: () => false,
      };
      pane.addItem(other);
      const container = scrollContainer();
      container.scrollTop = 3000 * panel._rowHeight;
      const top = container.scrollTop;
      assert.ok(top > 0);
      panel._onScroll();

      pane.activateItem(other);
      await globalThis.waitForFrames(() => rows().length === 0);
      pane.activateItem(panel);
      await globalThis.waitForFrames(() => rows().length > 0);
      assert.equal(container.scrollTop, top);
      assert.ok(renderedIndices().includes(3000));

      pane.activateItem(other);
      await globalThis.waitForFrames(() => rows().length === 0);
      await publish(["warning", "error"]);
      pane.activateItem(panel);
      await globalThis.waitForFrames(() => rows().length === 2);
      assert.equal(container.scrollTop, 0);
      assert.deepEqual(rowsInOrder(), ["Error", "Warning"]);
    });

    it("does not re-render for a scroll that does not change the window", (t) => {
      const update = t.mock.method(panel.refs.rows, "update");
      panel._onScroll();

      assert.equal(update.mock.callCount(), 0);
    });

    it("reuses the rendered block for small wheel steps", async (t) => {
      scrollContainer().scrollTop = 100 * panel._rowHeight;
      await panel.update();
      const update = t.mock.method(panel.refs.rows, "update");

      scrollContainer().scrollTop = 104 * panel._rowHeight;
      panel._onScroll();

      assert.equal(update.mock.callCount(), 0);
    });

    it("preserves overlapping row nodes and their positions across scroll blocks", async () => {
      const container = scrollContainer();
      const rowAt = (index) =>
        container.querySelector(`.diagnostics-row[data-visible-index="${index}"]`);
      const index = panel._window.end - 2;
      const row = rowAt(index);
      const excerpt = row.querySelector(".diagnostics-excerpt");
      const content = excerpt.firstChild;
      const documentTop = row.getBoundingClientRect().top + container.scrollTop;

      // Cross the lower edge and keep the overlapping rows in place.
      container.scrollTop = index * panel._rowHeight;
      await panel.update();

      assert.equal(rowAt(index), row);
      assert.equal(row.querySelector(".diagnostics-excerpt"), excerpt);
      assert.equal(excerpt.firstChild, content);
      assert.ok(Math.abs(row.getBoundingClientRect().top + container.scrollTop - documentTop) < 1);

      container.scrollTop = 0;
      await panel.update();

      assert.equal(rowAt(index), row);
      assert.equal(excerpt.firstChild, content);
    });

    it("mounts the wheel frame synchronously and skips the duplicate native notification", (t) => {
      const render = t.mock.method(panel.refs.rows, "render");
      const panelRender = t.mock.method(panel, "render");
      scrollContainer().scrollTop = 3000 * panel._rowHeight;
      panel._onScroll();
      assert.ok(renderedIndices().includes(3000));
      assert.ok(
        rows().length <= 2 * Math.ceil(scrollContainer().clientHeight / panel._rowHeight) + 2,
      );
      assert.equal(panelRender.mock.callCount(), 0);
      panel._onScroll();
      assert.equal(render.mock.callCount(), 1);
    });

    it("re-renders for a scroll that does change the window", (t) => {
      const update = t.mock.method(panel.refs.rows, "update");
      scrollContainer().scrollTop = 2000 * panel._rowHeight;
      panel._onScroll();

      assert.ok(update.mock.callCount() > 0);
    });

    it("scrolls a row far down the list into view without measuring it", () => {
      panel._scrollIndexIntoView(4000);

      const expected = 4000 * panel._rowHeight;
      assert.ok(scrollContainer().scrollTop > expected - panel._rowHeight * 20);
      assert.ok(renderedIndices().includes(4000));
    });

    // The point of the window is that a render costs what the viewport costs,
    // not what the message list costs. Fifty times the messages should not be
    // fifty times the render.
    it("renders in time that does not grow with the length of the list", async () => {
      const time = async (total) => {
        messages = [];
        for (let i = 0; i < total; i++) messages.push(message("error", i));
        normalize(messages);
        front.render({ messages });
        await panel.update();

        let best = Infinity;
        for (let run = 0; run < 4; run++) {
          panel._visibleCache = null;
          const started = performance.now();
          await panel.update();
          best = Math.min(best, performance.now() - started);
        }
        return best;
      };

      const small = await time(100);
      const large = await time(5000);

      // Sorting and filtering are still linear in the list, so this is not flat
      // — but a row per message was multiples of this. Generous slack keeps a
      // loaded runner green while still catching a return to rendering all of it.
      assert.ok(large < small * 8 + 100);
    });

    it("highlights the cursor's row once it is inside the window", async () => {
      const editor = await lumine.workspace.open();
      editor.setText("x\n".repeat(TOTAL));
      editor.setCursorBufferPosition([2000, 0]);
      panel.setEditor(editor);
      front.setViewMode("file");
      await panel.update();

      panel._updateCurrentRowHighlight();
      await panel.update();
      panel._updateCurrentRowHighlight();

      const current = panel.element.querySelector(".diagnostics-row.current");
      assert.notEqual(current, null);
      assert.equal(parseInt(current.dataset.visibleIndex, 10), 2000);
      editor.destroy();
    });

    it("lets the current row leave the viewport and restores its highlight on return", async () => {
      const editor = await lumine.workspace.open();
      try {
        editor.setText("x\n".repeat(TOTAL));
        editor.setCursorBufferPosition([2000, 0]);
        panel.setEditor(editor);
        await panel.update();
        await panel.update();
        assert.equal(panel._currentMessage(), messages[2000]);

        for (const row of [4000, 0]) {
          scrollContainer().scrollTop = row * panel._rowHeight;
          const scrollTop = scrollContainer().scrollTop;
          panel._onScroll();
          await panel.update();

          assert.equal(scrollContainer().scrollTop, scrollTop);
          assert.ok(!renderedIndices().includes(2000));
          assert.equal(panel._currentRowIndex, 2000);
          assert.equal(panel._currentMessage(), messages[2000]);
          assert.equal(panel.element.querySelector(".diagnostics-row.current"), null);
        }

        scrollContainer().scrollTop = 2000 * panel._rowHeight;
        panel._onScroll();
        await panel.update();

        assert.equal(panel._currentMessage(), messages[2000]);
        assert.equal(
          panel.element.querySelector(".diagnostics-row.current")?.dataset.visibleIndex,
          "2000",
        );
      } finally {
        editor.destroy();
      }
    });

    it("reveals a different cursor row after the user scrolls away", async () => {
      const editor = await lumine.workspace.open();
      try {
        editor.setText("x\n".repeat(TOTAL));
        editor.setCursorBufferPosition([2000, 0]);
        panel.setEditor(editor);
        await panel.update();
        await panel.update();
        scrollContainer().scrollTop = 4000 * panel._rowHeight;
        panel._onScroll();
        await panel.update();

        editor.setCursorBufferPosition([2500, 0]);
        await conditionPromise(
          () => panel._currentMessage() === messages[2500],
          "throttled cursor update",
        );
        await panel.update();

        const container = scrollContainer();
        const rowTop = 2500 * panel._rowHeight;
        assert.ok(container.scrollTop <= rowTop);
        assert.ok(container.scrollTop + container.clientHeight >= rowTop + panel._rowHeight);
        assert.equal(panel._currentMessage(), messages[2500]);
      } finally {
        editor.destroy();
      }
    });

    it("starts keyboard navigation from the current message outside the viewport", async () => {
      const editor = await lumine.workspace.open();
      try {
        editor.setText("x\n".repeat(TOTAL));
        editor.setCursorBufferPosition([2000, 0]);
        panel.setEditor(editor);
        await panel.update();
        await panel.update();
        scrollContainer().scrollTop = 4000 * panel._rowHeight;
        panel._onScroll();
        await panel.update();
        assert.equal(panel.element.querySelector(".diagnostics-row.current"), null);

        panel._moveFocus(1);
        await panel.update();

        assert.equal(panel._focusedMessage, messages[2001]);
      } finally {
        editor.destroy();
      }
    });
  });

  // The panel is built at activation and updated on every publish, whether or
  // not it was ever opened. It used to answer that with a full bootstrap window
  // — 200 rows, markdown and all — because a panel nobody can see measures no
  // row height, which is the same condition as a first render.
  describe("while nothing can see it", () => {
    const rowCount = () => panel.element.querySelectorAll(".diagnostics-row").length;

    it("renders no rows once it leaves the document", async () => {
      await publish(["error", "warning", "info"]);
      assert.equal(rowCount(), 3);

      panel.element.remove();
      await panel.update();

      assert.equal(rowCount(), 0);
    });

    it("renders no rows while an ancestor is hiding it", async () => {
      await publish(["error", "warning"]);
      panel.element.style.display = "none";
      await panel.update();
      assert.equal(rowCount(), 0);

      panel.element.style.display = "";
      await panel.update();
      assert.equal(rowCount(), 2);
    });

    it("does not sort the list it is not rendering", async (t) => {
      await publish(["error", "warning"]);
      panel.element.remove();
      const visible = t.mock.method(panel, "_visibleMessages");

      await panel.update();

      assert.equal(visible.mock.callCount(), 0);
    });

    // The whole point of the guard above: a panel that renders nothing until it
    // is seen has to render as soon as it is. Opened as a real pane item rather
    // than attached by hand, so this covers the path a user takes.
    it("renders as soon as it is opened in the workspace", async () => {
      globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
      panel.element.remove();
      await publish(["error", "warning"]);
      assert.equal(rowCount(), 0);

      await panel.toggle();

      assert.equal(panel._isOnScreen(), true);
      assert.equal(rowCount(), 2);

      await panel.toggle();
      assert.equal(panel._isOnScreen(), false);
    });

    // A dock closes by shrinking a mask over content that keeps its own size,
    // so neither the element nor the ResizeObserver on it notices. Without a
    // subscription to the dock the panel would come back empty.
    it("follows the dock it lives in being closed and reopened", async () => {
      globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
      panel.element.remove();
      await publish(["error"]);
      await panel.toggle();
      assert.equal(rowCount(), 1);

      const dock = lumine.workspace.paneContainerForItem(panel);
      dock.hide();
      await conditionPromise(() => rowCount() === 0);

      dock.show();
      await conditionPromise(() => rowCount() === 1);
    });

    // Runs on every cursor move as well, so it is the one that costs while
    // typing rather than the one that costs while linting.
    it("does not look for the cursor's row", async (t) => {
      const editor = await lumine.workspace.open();
      panel.setEditor(editor);
      await publish(["error"]);
      panel.element.remove();
      const sorted = t.mock.method(panel, "_getSortedMessages");

      panel._updateCurrentRowHighlight();

      assert.equal(sorted.mock.callCount(), 0);
      editor.destroy();
    });
  });

  // A buffer that has never been saved has no path, so its messages name the
  // buffer. The panel has to label and navigate them without one.
  describe("a message with no file path", () => {
    let editor;

    const publishBufferMessage = async () => {
      messages = [
        {
          severity: "error",
          excerpt: "no such word",
          linterName: "spec",
          location: {
            buffer: editor.getBuffer(),
            position: [
              [0, 6],
              [0, 9],
            ],
          },
        },
      ];
      normalize(messages);
      front.render({ messages });
      await panel.update();
    };

    beforeEach(async () => {
      editor = await lumine.workspace.open();
      editor.setText("const foo = 1;\n");
      front.setViewMode("project");
      await panel.update();
    });

    afterEach(() => {
      editor.destroy();
    });

    it("labels the row untitled rather than leaving the cell blank", async () => {
      await publishBufferMessage();

      const row = panel.element.querySelector(".diagnostics-row");
      assert.equal(row.querySelector(".diagnostics-file-path").textContent, "untitled");
    });

    it("uses a named buffer in project rows and links to the same file", async (t) => {
      const file = path.resolve("project", "src", "main.js");
      editor.getBuffer().setPath(file);
      const returnValue = ["project", "src/main.js"];
      t.mock.method(lumine.project, "relativizePath", () => returnValue);
      await publishBufferMessage();
      messages[0].relatedInformation = [
        { message: "Origin", location: { file, position: messages[0].location.position } },
      ];
      front.render({ messages });
      await panel.update();
      assert.equal(panel.element.querySelector(".diagnostics-file-path").title, file);
      assert.equal(
        panel.element.querySelector(".diagnostics-related-location").textContent,
        "main.js:1:7",
      );
    });

    it("copies a buffer-only location using its current path when available", async (t) => {
      const copy = t.mock.method(lumine.clipboard, "write", () => {});
      await publishBufferMessage();
      const row = panel.element.querySelector(".diagnostics-row");
      for (const file of [undefined, path.resolve("saved.js")]) {
        if (file) editor.getBuffer().setPath(file);
        await lumine.commands.dispatch(row, "diagnostics:copy-details");
        const { location } = JSON.parse(copy.mock.calls.at(-1).arguments[0]);
        assert.equal(location.file, file);
        assert.equal(location.buffer, undefined);
        assert.equal(messages[0].location.file, undefined);
      }
    });

    it("reveals it through the workspace in the editor's shared scroll zone", async (t) => {
      const open = t.mock.method(lumine.workspace, "open");
      const requestedScroll = t.mock.fn();
      editor.onDidRequestAutoscroll(requestedScroll);
      lumine.config.set("editor.scrollZone", [25, 75]);
      await publishBufferMessage();

      await panel._openMessage(messages[0]);

      globalThis.assertCalledWith(open, editor, { searchAllPanes: true });
      assert.deepEqual(editor.getCursorBufferPosition().toArray(), [0, 6]);
      assert.deepEqual(requestedScroll.mock.calls.at(-1).arguments[0].options.mode, [25, 75]);
    });

    it("uses the buffer index and abandons a split that closes during navigation", async (t) => {
      await publishBufferMessage();
      const copy = editor.copy();
      const pane = lumine.workspace
        .paneForItem(editor)
        .splitLeft({ items: [copy], activate: false });
      try {
        const position = editor.getCursorBufferPosition();
        const opening = Promise.withResolvers();
        const open = t.mock.method(lumine.workspace, "open", () => opening.promise);
        const scan = t.mock.method(lumine.workspace, "getTextEditors");
        const lookup = t.mock.method(lumine.workspace, "getTextEditorsForBuffer");
        const move = t.mock.method(copy, "setCursorBufferPosition");
        messages[0].location.file = "/old-name.js";
        const pending = panel._openMessage(messages[0]);
        assert.deepEqual(globalThis.callArgs(lookup), [[editor.getBuffer()]]);
        assert.equal(scan.mock.callCount(), 0);
        assert.deepEqual(globalThis.callArgs(open), [[copy, { searchAllPanes: true }]]);
        copy.destroy();
        opening.resolve(copy);
        await pending;
        assert.equal(move.mock.callCount(), 0);
        assert.deepEqual(editor.getCursorBufferPosition(), position);
      } finally {
        if (!pane.isDestroyed()) pane.destroy();
      }
    });

    it("does nothing when no editor is showing the buffer any more", async (t) => {
      await publishBufferMessage();
      const orphan = { getPath: () => null };
      messages[0].location.buffer = orphan;
      const open = t.mock.method(lumine.workspace, "open");

      panel.element.querySelector(".diagnostics-row").click();

      assert.equal(open.mock.callCount(), 0);
    });
  });
});
