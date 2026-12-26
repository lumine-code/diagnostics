const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Diagnostics } = require("../../lib/diagnostics");
const { Front } = require("../../lib/front");
const { fakeHub, normalize } = require("../../spec/fake-hub");

describe("Panel diagnostic navigation", () => {
  let panel;
  let front;
  let messages;
  let currentMessages;
  let cursorEditor;
  let editors;

  const diagnostic = (excerpt, row = 0, severity = "warning", file = "/a.js") => ({
    severity,
    excerpt,
    location: {
      file,
      position: [
        [row, 0],
        [row, 1],
      ],
    },
  });
  const buttons = () => Array.from(panel.element.querySelectorAll("button.diagnostics-navigation"));
  const clearButton = () => panel.element.querySelector("button.diagnostics-clear");
  const publish = async (next) => {
    messages = normalize(next);
    front.render({ messages });
    await panel.update();
  };
  const deferred = () => {
    let resolve;
    const promise = new Promise((done) => {
      resolve = done;
    });
    return { promise, resolve };
  };

  beforeEach(async () => {
    lumine.config.set("diagnostics.defaultSortMethod", "position");
    messages = [];
    currentMessages = null;
    cursorEditor = null;
    editors = [];
    front = new Front();
    front.attach(
      fakeHub({
        messages: () => messages,
        current: () => currentMessages ?? messages,
        editor: () => cursorEditor,
      }),
    );
    panel = new Diagnostics(front);
    front.panel = panel;
    globalThis.attachToDOM(panel.element);
    await panel.update();
  });

  afterEach(async () => {
    if (panel && !panel.destroyed) await panel.destroy();
    front.dispose();
    for (const editor of editors) editor.destroy();
  });

  it("wires accessible previous and next buttons and disables them for an empty list", async (t) => {
    const [previous, next] = buttons();
    assert.equal(previous.getAttribute("aria-label"), "Previous Diagnostic");
    assert.equal(next.getAttribute("aria-label"), "Next Diagnostic");
    assert.equal(previous.disabled, true);
    assert.equal(next.disabled, true);
    const navigate = t.mock.method(panel, "_navigateMessage", () => {});
    previous.click();
    next.click();
    assert.equal(navigate.mock.callCount(), 0);

    await publish([diagnostic("one")]);
    assert.equal(previous.disabled, false);
    assert.equal(next.disabled, false);
    previous.click();
    next.click();
    assert.deepEqual(
      navigate.mock.calls.map((call) => call.arguments),
      [[-1], [1]],
    );
  });

  it("does nothing when navigation is called on an empty or fully filtered list", async (t) => {
    const reveal = t.mock.method(front, "revealMessage", () => {});
    const scrollbar = t.mock.method(lumine.scrollbars, "reveal", () => {});
    await panel._navigateMessage(1);
    await publish([diagnostic("one")]);
    panel.toggleVisibility("warning");
    await panel.update();
    await panel._navigateMessage(-1);
    assert.equal(reveal.mock.callCount(), 0);
    assert.equal(scrollbar.mock.callCount(), 0);
    assert.equal(
      buttons().every((button) => button.disabled),
      true,
    );

    panel.toggleVisibility("warning");
    await panel.update();
    assert.equal(
      buttons().every((button) => !button.disabled),
      true,
    );
    await panel._navigateMessage(1);
    assert.deepEqual(
      reveal.mock.calls.map((call) => call.arguments),
      [[messages[0]]],
    );
    assert.deepEqual(
      scrollbar.mock.calls.map((call) => call.arguments),
      [[panel.refs.scrollport]],
    );
  });

  it("reveals its exact scrollport once for previous and next on an already visible single row", async (t) => {
    await publish([diagnostic("only")]);
    const scrollport = panel.refs.scrollport;
    const position = [scrollport.scrollTop, scrollport.scrollLeft];
    const scrollbar = t.mock.method(lumine.scrollbars, "reveal", () => {});
    const navigate = t.mock.method(front, "revealMessage", () => {});
    for (const delta of [-1, 1]) {
      scrollbar.mock.resetCalls();
      await panel._navigateMessage(delta);
      assert.deepEqual(
        scrollbar.mock.calls.map((call) => call.arguments),
        [[scrollport]],
      );
      assert.deepEqual(navigate.mock.calls.at(-1).arguments, [messages[0]]);
      assert.deepEqual([scrollport.scrollTop, scrollport.scrollLeft], position);
    }
  });

  it("keeps sorting, message refreshes and scroll events quiet", async (t) => {
    await publish([diagnostic("first", 0), diagnostic("second", 1)]);
    const scrollbar = t.mock.method(lumine.scrollbars, "reveal", () => {});
    panel.setSortMethod("severity");
    await panel.update();
    await publish([...messages, diagnostic("third", 2)]);
    panel.refs.scrollport.dispatchEvent(new Event("scroll"));
    await panel.update();
    assert.equal(scrollbar.mock.callCount(), 0);
  });

  it("disables clearing an empty or disconnected hub and guards direct calls", async (t) => {
    const clear = t.mock.method(front, "clearMessages", () => {});
    assert.equal(clearButton().getAttribute("aria-label"), "Clear All Diagnostics");
    assert.equal(clearButton().disabled, true);
    clearButton().click();
    panel._clearMessages();

    await publish([diagnostic("one")]);
    assert.equal(clearButton().disabled, false);
    front.detach();
    await panel.update();
    assert.equal(clearButton().disabled, true);
    clearButton().click();
    panel._clearMessages();
    assert.equal(clear.mock.callCount(), 0);
  });

  it("clears all diagnostics even when the current file or severity filter shows none", async (t) => {
    currentMessages = [];
    await publish([diagnostic("another file", 0, "warning", "/b.js")]);
    assert.equal(
      buttons().every((button) => button.disabled),
      true,
    );
    assert.equal(clearButton().disabled, false);
    const clear = t.mock.method(front.hub, "clearMessages", () => {});
    clearButton().click();
    assert.equal(clear.mock.callCount(), 1);

    front.setViewMode("project");
    panel.toggleVisibility("warning");
    await panel.update();
    assert.equal(
      buttons().every((button) => button.disabled),
      true,
    );
    assert.equal(clearButton().disabled, false);
    clearButton().click();
    assert.equal(clear.mock.callCount(), 2);
  });

  it("follows descending panel sort and severity filters while wrapping at both ends", async (t) => {
    await publish([
      diagnostic("error", 0, "error"),
      diagnostic("warning", 1),
      diagnostic("info", 2, "info"),
      diagnostic("hint", 3, "hint"),
    ]);
    panel.setSortMethod("severity");
    panel.setSortMethod("severity");
    panel.toggleVisibility("warning");
    await panel.update();
    const reveal = t.mock.method(front, "revealMessage", () => {});

    for (let step = 0; step < 4; step++) await panel._navigateMessage(1);
    await panel._navigateMessage(-1);

    assert.deepEqual(
      reveal.mock.calls.map((call) => call.arguments).map(([message]) => message.excerpt),
      ["hint", "info", "error", "hint", "error"],
    );
  });

  it("enters from the last message for previous and wraps to the first for next", async (t) => {
    await publish([diagnostic("first", 0), diagnostic("last", 1)]);
    const reveal = t.mock.method(front, "revealMessage", () => {});
    await panel._navigateMessage(-1);
    await panel._navigateMessage(1);
    assert.deepEqual(
      reveal.mock.calls.map((call) => call.arguments),
      [[messages[1]], [messages[0]]],
    );
  });

  it("starts from the keyboard selection ahead of an earlier button navigation anchor", async (t) => {
    await publish([diagnostic("first", 0), diagnostic("second", 1), diagnostic("third", 2)]);
    const reveal = t.mock.method(front, "revealMessage", () => {});
    await panel._navigateMessage(1);
    panel._setFocusedMessage(messages[1]);
    await panel.update();
    await panel._navigateMessage(1);
    assert.deepEqual(reveal.mock.calls.at(-1).arguments, [messages[2]]);
    assert.equal(panel._focusedMessage, null);
  });

  it("advances through messages at the same cursor position after focus leaves the panel", async (t) => {
    const editor = await lumine.workspace.open();
    editors.push(editor);
    editor.setText("a\nb\nc\n");
    editor.setCursorBufferPosition([1, 0]);
    cursorEditor = editor;
    front.hub.getMessagesAtPosition = () => messages;
    front.setEditor();
    await publish([diagnostic("first", 1), diagnostic("second", 1), diagnostic("third", 1)]);
    const reveal = t.mock.method(front, "revealMessage", () => {
      panel.element.dispatchEvent(new FocusEvent("focusout", { relatedTarget: editor.element }));
    });

    await panel._navigateMessage(1);
    assert.equal(panel._currentMessage(), messages[1]);
    await panel._navigateMessage(1);
    assert.equal(panel._currentMessage(), messages[2]);
    await panel._navigateMessage(1);
    assert.equal(panel._currentMessage(), messages[0]);

    assert.deepEqual(
      reveal.mock.calls.map((call) => call.arguments),
      [[messages[1]], [messages[2]], [messages[0]]],
    );
  });

  it("uses only current-file messages in file mode and opens the full project after switching mode", async (t) => {
    const own = diagnostic("own", 0, "warning", "/b.js");
    const foreign = diagnostic("foreign", 0, "warning", "/a.js");
    currentMessages = [own];
    await publish([foreign, own]);
    const reveal = t.mock.method(front, "revealMessage", () => {});
    const open = t.mock.method(panel, "_openMessage", () => {});
    await panel._navigateMessage(1);
    await panel._navigateMessage(1);
    assert.deepEqual(
      reveal.mock.calls.map((call) => call.arguments),
      [[own], [own]],
    );
    assert.equal(open.mock.callCount(), 0);

    front.setViewMode("project");
    await panel.update();
    await panel._navigateMessage(1);
    assert.deepEqual(
      open.mock.calls.map((call) => call.arguments),
      [[foreign]],
    );
  });

  it("keeps its project position when opening another file resets the current editor", async (t) => {
    const firstEditor = await lumine.workspace.open();
    const secondEditor = await lumine.workspace.open();
    editors.push(firstEditor, secondEditor);
    await publish([
      diagnostic("first", 1, "warning", "/a.js"),
      diagnostic("second", 2, "warning", "/b.js"),
    ]);
    front.setViewMode("project");
    await panel.update();
    const open = t.mock.method(lumine.workspace, "open", (file) => {
      currentMessages = messages.filter((message) => message.location.file === file);
      cursorEditor = file === "/a.js" ? firstEditor : secondEditor;
      front.setEditor();
      return Promise.resolve(cursorEditor);
    });

    await panel._navigateMessage(1);
    await panel._navigateMessage(1);
    await panel._navigateMessage(1);

    assert.deepEqual(
      open.mock.calls.map((call) => call.arguments).map(([file]) => file),
      ["/a.js", "/b.js", "/a.js"],
    );
    assert.deepEqual(open.mock.calls.at(0).arguments[1], {
      initialLine: 1,
      initialColumn: 0,
      pending: true,
      searchAllPanes: true,
    });
  });

  it("retains the anchor across replacement objects and drops it when removed or filtered out", async (t) => {
    await publish([
      diagnostic("first", 0, "error"),
      diagnostic("second", 1),
      diagnostic("third", 2),
    ]);
    const reveal = t.mock.method(front, "revealMessage", () => {});
    await panel._navigateMessage(1);
    const replacement = { ...messages[0], description: "updated" };
    await publish([replacement, messages[1], messages[2]]);
    assert.equal(panel._navigationMessage, replacement);
    await panel._navigateMessage(1);
    assert.deepEqual(reveal.mock.calls.at(-1).arguments, [messages[1]]);

    await publish([messages[0], messages[2]]);
    assert.equal(panel._navigationMessage, null);
    await panel._navigateMessage(1);
    assert.deepEqual(reveal.mock.calls.at(-1).arguments, [replacement]);
    panel.toggleVisibility("error");
    await panel.update();
    assert.equal(panel._navigationMessage, null);
    await panel._navigateMessage(1);
    assert.deepEqual(reveal.mock.calls.at(-1).arguments, [messages[1]]);
  });

  it("disables both buttons during an asynchronous reveal and ignores concurrent navigation", async (t) => {
    await publish([diagnostic("first", 0), diagnostic("second", 1)]);
    const pending = deferred();
    const reveal = t.mock.method(front, "revealMessage", () => pending.promise);
    const navigation = panel._navigateMessage(1);
    await conditionPromise(() => reveal.mock.callCount() === 1);
    assert.equal(
      buttons().every((button) => button.disabled),
      true,
    );
    assert.equal(clearButton().disabled, true);
    const dispatch = t.mock.method(lumine.commands, "dispatch", () => {});
    panel._clearMessages();
    assert.equal(dispatch.mock.callCount(), 0);
    await panel._navigateMessage(1);
    assert.equal(reveal.mock.callCount(), 1);

    pending.resolve();
    await navigation;
    assert.equal(
      buttons().every((button) => !button.disabled),
      true,
    );
    assert.equal(clearButton().disabled, false);
    await panel._navigateMessage(1);
    assert.deepEqual(reveal.mock.calls.at(-1).arguments, [messages[1]]);
  });

  it("unlocks navigation after a reveal fails", async (t) => {
    await publish([diagnostic("first", 0), diagnostic("second", 1)]);
    const reveal = t.mock.method(front, "revealMessage", () => Promise.reject(new Error("failed")));
    await assert.rejects(
      panel._navigateMessage(1),
      (error) => error instanceof Error && error.message === "failed",
    );
    assert.equal(panel._navigating, false);
    assert.equal(
      buttons().every((button) => !button.disabled),
      true,
    );

    reveal.mock.mockImplementation(() => undefined);
    await panel._navigateMessage(1);
    assert.deepEqual(reveal.mock.calls.at(-1).arguments, [messages[1]]);
  });

  it("abandons a project target when the scope changes before navigation renders", async (t) => {
    await publish([diagnostic("foreign", 0, "warning", "/b.js")]);
    front.setViewMode("project");
    await panel.update();
    const pending = deferred();
    t.mock.method(panel, "update", () => pending.promise);
    const open = t.mock.method(panel, "_openMessage", () => {});
    const reveal = t.mock.method(front, "revealMessage", () => {});
    const scrollbar = t.mock.method(lumine.scrollbars, "reveal", () => {});
    const navigation = panel._navigateMessage(1);
    front.setViewMode("file");
    pending.resolve();
    await navigation;
    assert.equal(open.mock.callCount(), 0);
    assert.equal(reveal.mock.callCount(), 0);
    assert.equal(scrollbar.mock.callCount(), 0);
    assert.equal(panel._navigating, false);
  });

  for (const change of ["removed", "filtered"]) {
    it(`abandons a target ${change} before navigation renders`, async (t) => {
      await publish([diagnostic("first", 0, "error"), diagnostic("second", 1)]);
      const pending = deferred();
      t.mock.method(panel, "update", () => pending.promise);
      const reveal = t.mock.method(front, "revealMessage", () => {});
      const scrollbar = t.mock.method(lumine.scrollbars, "reveal", () => {});
      const navigation = panel._navigateMessage(1);
      if (change === "removed") {
        messages = messages.slice(1);
        front.render({ messages });
      } else {
        panel.toggleVisibility("error");
      }
      pending.resolve();
      await navigation;
      assert.equal(reveal.mock.callCount(), 0);
      assert.equal(scrollbar.mock.callCount(), 0);
      assert.equal(panel._navigating, false);
    });
  }

  it("reveals the latest canonical target when metadata changes before navigation renders", async (t) => {
    await publish([diagnostic("first")]);
    const pending = deferred();
    t.mock.method(panel, "update", () => pending.promise);
    const reveal = t.mock.method(front, "revealMessage", () => {});
    const navigation = panel._navigateMessage(1);
    const replacement = { ...messages[0], description: "updated" };
    messages = [replacement];
    front.render({ messages, updated: [replacement], added: [], removed: [] });
    pending.resolve();
    await navigation;
    assert.deepEqual(
      reveal.mock.calls.map((call) => call.arguments),
      [[replacement]],
    );
  });

  it("does not update the panel after destruction while a reveal is pending", async (t) => {
    await publish([diagnostic("first")]);
    const pending = deferred();
    const reveal = t.mock.method(front, "revealMessage", () => pending.promise);
    const navigation = panel._navigateMessage(1);
    await conditionPromise(() => reveal.mock.callCount() === 1);
    const update = t.mock.method(panel, "update");
    await panel.destroy();
    update.mock.resetCalls();
    pending.resolve();
    await navigation;
    assert.equal(update.mock.callCount(), 0);
  });

  it("drops the button anchor when the user moves the editor cursor", async (t) => {
    const editor = await lumine.workspace.open();
    editors.push(editor);
    editor.setText("a\nb\nc\n");
    cursorEditor = editor;
    front.setEditor();
    await publish([diagnostic("first", 0), diagnostic("second", 1)]);
    t.mock.method(front, "revealMessage", () => {});
    await panel._navigateMessage(1);
    assert.notEqual(panel._navigationMessage, null);

    editor.setCursorBufferPosition([2, 0]);
    assert.equal(panel._navigationMessage, null);
  });
});
