const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { StatusPanel } = require("../../lib/status");
const { Front } = require("../../lib/front");
const { fakeHub, SEVERITIES } = require("../../spec/fake-hub");

// Counters follow the hub's severity vocabulary. An empty snapshot keeps a
// neutral panel control without claiming that a provider completed a check.
describe("lib/status", () => {
  let status;
  let front;
  let messages;
  let lintingDisabled;

  const message = (severity) => ({ severity, excerpt: severity, location: { file: "/a.js" } });

  const tileFor = (severity) => status.counters.find((tile) => tile.severity.name === severity);
  const isHidden = (severity) =>
    tileFor(severity).counter.classList.contains("diagnostics-status-counter-hidden");
  const visibleSeverities = () =>
    status.counters
      .filter(({ severity }) => !isHidden(severity.name))
      .map(({ severity }) => severity.name);
  const tooltipTitle = (element = status.element) => {
    const content = document.createElement("div");
    content.innerHTML = lumine.tooltips.findTooltips(element)[0].getTitle();
    content.querySelector(".key-bindings")?.remove();
    return content.textContent.trim();
  };

  beforeEach(() => {
    messages = [];
    lintingDisabled = false;
    lumine.config.set("diagnostics.statusMode", true);
    front = new Front();
    // Whether linting is disabled is a question about an editor's buffer.
    const editor = {};
    const hub = fakeHub({ messages: () => messages, editor: () => editor });
    hub.isLintingDisabled = () => lintingDisabled;
    front.attach(hub);
    status = new StatusPanel(front);
    front.status = status;
  });

  afterEach(() => {
    status.destroy();
    front.dispose();
  });

  it("renders the current counts once on each status bar connection", (t) => {
    messages = [message("warning")];
    front.render({ messages });
    const counts = t.mock.method(front, "getMessageCounts");
    const bar = { addLeftTile: () => ({ destroy() {} }) };
    for (let i = 1; i <= 2; i++) {
      const panel = new StatusPanel(front, bar);
      try {
        assert.equal(panel.editor, front.editor);
        assert.equal(panel.messageCount, 1);
        assert.equal(counts.mock.callCount(), i);
      } finally {
        panel.destroy();
      }
    }
  });

  it("updates the counters once when the active editor changes or the hub detaches", (t) => {
    const update = t.mock.method(status, "update");
    front.setEditor();
    assert.equal(status.editor, front.editor);
    assert.equal(update.mock.callCount(), 1);
    front.detach();
    assert.equal(status.editor, null);
    assert.equal(update.mock.callCount(), 2);
  });

  it("keeps unchanged counter text and accessibility attributes stable across editor changes", () => {
    messages = [message("warning")];
    front.render({ messages });
    const observer = new MutationObserver(() => {});
    observer.observe(status.element, { attributes: true, childList: true, subtree: true });
    try {
      front.setEditor();
      assert.deepEqual(observer.takeRecords(), []);
      messages = [];
      front.render({ messages });
      assert.ok(observer.takeRecords().length > 0);
    } finally {
      observer.disconnect();
    }
  });

  it("builds one tile per severity, in precedence order", () => {
    assert.deepEqual(
      status.counters.map((tile) => tile.severity.name),
      ["error", "warning", "info", "hint"],
    );
    assert.ok(tileFor("hint").counter.querySelector(".icon").classList.contains("icon-light-bulb"));
  });

  it("describes the message count and primary action in the current scope", () => {
    assert.equal(status.projectIcon.hidden, true);
    assert.equal(tooltipTitle(), "File diagnostics: no messages. Click to toggle the panel.");
    messages = [message("warning")];
    front.render({ messages });
    assert.equal(tooltipTitle(), "File diagnostics: 1 message. Click to toggle the panel.");
    messages = [message("warning"), message("hint")];
    front.render({ messages });
    assert.equal(tooltipTitle(), "File diagnostics: 2 messages. Click to toggle the panel.");
    front.setViewMode("project");
    assert.equal(status.projectIcon.hidden, false);
    assert.ok(status.projectIcon.classList.contains("icon-file-directory"));
    assert.equal(tooltipTitle(), "Project diagnostics: 2 messages. Click to toggle the panel.");
    messages = [];
    front.render({ messages });
    assert.equal(tooltipTitle(), "Project diagnostics: no messages. Click to toggle the panel.");
    assert.equal(status.projectIcon.hidden, false);
    front.setViewMode("file");
    assert.equal(status.projectIcon.hidden, true);
  });

  it("keeps an omitted-only result visible in compact mode and follows the selected scope", () => {
    lumine.config.set("diagnostics.statusMode", false);
    front.hub.getOmittedCount = () => 37;
    front.hub.getCurrentOmittedCount = () => 12;
    front.updateSurfaces();
    assert.equal(status.omittedLabel.hidden, false);
    assert.equal(status.omittedLabel.textContent, "12 omitted");
    assert.ok(!status.element.classList.contains("diagnostics-status-hidden"));
    assert.equal(
      tooltipTitle(),
      "File diagnostics: no messages shown. 12 omitted. Click to toggle the panel.",
    );

    front.setViewMode("project");
    assert.equal(status.omittedLabel.textContent, "37 omitted");
    front.detach();
    assert.equal(status.omittedLabel.hidden, true);
    assert.ok(status.element.classList.contains("diagnostics-status-hidden"));
  });

  it("keeps a neutral status-bar control before the hub or an editor exists", (t) => {
    const tile = { destroy: t.mock.fn() };
    const statusBar = {
      addLeftTile: t.mock.fn(() => tile),
    };
    const noEditorFront = new Front();
    const noEditorStatus = new StatusPanel(noEditorFront, statusBar);
    noEditorFront.status = noEditorStatus;

    globalThis.assertCalledWith(statusBar.addLeftTile, { item: noEditorStatus, priority: 210 });
    assert.deepEqual(
      noEditorStatus.counters.map((entry) => entry.severity.name),
      ["error", "warning", "info", "hint"],
    );
    for (const { counter, label } of noEditorStatus.counters) {
      assert.ok(counter.classList.contains("diagnostics-status-counter-hidden"));
      assert.equal(label.textContent, "0");
    }
    assert.equal(noEditorStatus.stateIcon.hidden, false);
    assert.ok(noEditorStatus.stateIcon.classList.contains("icon-checklist"));
    assert.ok(noEditorStatus.element.classList.contains("diagnostics-status-unavailable"));
    assert.equal(
      tooltipTitle(noEditorStatus.element),
      "Diagnostics unavailable. Click to toggle the panel.",
    );

    noEditorStatus.setEditor({});
    noEditorStatus.setEditor(null);
    assert.equal(statusBar.addLeftTile.mock.callCount(), 1);

    noEditorStatus.destroy();
    assert.equal(tile.destroy.mock.callCount(), 1);
    noEditorFront.dispose();
  });

  it("counts each severity into its own tile", () => {
    messages = [message("error"), message("hint"), message("hint"), message("warning")];
    status.update();
    assert.equal(tileFor("error").label.textContent, "1");
    assert.equal(tileFor("warning").label.textContent, "1");
    assert.equal(tileFor("info").label.textContent, "0");
    assert.equal(tileFor("hint").label.textContent, "2");
    assert.deepEqual(visibleSeverities(), ["error", "warning", "hint"]);
    assert.equal(status.stateIcon.hidden, true);
  });

  it("replaces all zero counters with one neutral icon and restores it after messages clear", () => {
    assert.ok(!status.element.classList.contains("diagnostics-status-unavailable"));
    assert.deepEqual(visibleSeverities(), []);
    assert.equal(status.stateIcon.hidden, false);
    assert.ok(status.stateIcon.classList.contains("icon-checklist"));

    messages = [message("info")];
    front.render({ messages });
    assert.deepEqual(visibleSeverities(), ["info"]);
    assert.equal(status.stateIcon.hidden, true);

    messages = [];
    front.render({ messages });
    assert.deepEqual(visibleSeverities(), []);
    assert.equal(status.stateIcon.hidden, false);
    assert.ok(status.stateIcon.classList.contains("icon-checklist"));
  });

  it("returns to an unavailable neutral state when the hub detaches and restores on attach", () => {
    messages = [message("warning")];
    front.render({ messages });
    const hub = front.hub;

    front.detach();
    assert.ok(status.element.classList.contains("diagnostics-status-unavailable"));
    assert.deepEqual(visibleSeverities(), []);
    assert.equal(status.stateIcon.hidden, false);
    assert.ok(status.stateIcon.classList.contains("icon-checklist"));
    assert.equal(tooltipTitle(), "Diagnostics unavailable. Click to toggle the panel.");

    front.attach(hub);
    assert.ok(!status.element.classList.contains("diagnostics-status-unavailable"));
    assert.deepEqual(visibleSeverities(), ["warning"]);
    assert.equal(status.stateIcon.hidden, true);
    assert.equal(tooltipTitle(), "File diagnostics: 1 message. Click to toggle the panel.");
  });

  it("ignores a severity outside the model rather than miscounting it", () => {
    messages = [message("boom")];
    status.update();
    for (const tile of status.counters) {
      assert.equal(tile.label.textContent, "0");
    }
  });

  it("colors a tile only while it has something to report", () => {
    status.update();
    assert.ok(!tileFor("error").counter.classList.contains("text-error"));
    messages = [message("error")];
    status.update();
    assert.ok(tileFor("error").counter.classList.contains("text-error"));
  });

  it("reuses current-file counts for an unchanged snapshot", (t) => {
    const severity = t.mock.fn(() => "error");
    const diagnostic = message("error");
    Object.defineProperty(diagnostic, "severity", { get: severity });
    messages = [diagnostic];
    status.update();
    severity.mock.resetCalls();

    status.update();

    assert.equal(severity.mock.callCount(), 0);
    assert.equal(tileFor("error").label.textContent, "1");
  });

  it("updates project tallies from deltas without recounting unchanged messages", (t) => {
    const severity = t.mock.fn(() => "error");
    const error = message("error");
    Object.defineProperty(error, "severity", { get: severity });
    const warning = message("warning");
    messages = [error, warning];
    front.render({ messages });
    front.setViewMode("project");
    severity.mock.resetCalls();
    const hint = message("hint");
    messages = [error, hint];

    front.render({ added: [hint], removed: [warning], messages });

    assert.equal(severity.mock.callCount(), 0);
    assert.equal(tileFor("error").label.textContent, "1");
    assert.equal(tileFor("warning").label.textContent, "0");
    assert.equal(tileFor("hint").label.textContent, "1");
  });

  it("keeps project counts across metadata-only replacement objects", (t) => {
    const original = message("warning");
    messages = [original];
    front.render({ messages });
    front.setViewMode("project");
    const severity = t.mock.fn(() => "warning");
    const replacement = { ...original, description: "updated details" };
    Object.defineProperty(replacement, "severity", { get: severity });
    messages = [replacement];

    front.render({ added: [], removed: [], updated: [replacement], messages });

    assert.equal(severity.mock.callCount(), 0);
    assert.equal(tileFor("warning").label.textContent, "1");
  });

  it("recounts a full snapshot when the hub omits deltas", () => {
    messages = [message("warning")];
    front.render({ messages });
    front.setViewMode("project");
    messages = [message("error"), message("error")];

    front.render({ messages });

    assert.equal(tileFor("warning").label.textContent, "0");
    assert.equal(tileFor("error").label.textContent, "2");
  });

  it("recounts when delta lengths do not describe the full snapshot", () => {
    messages = [message("warning")];
    front.render({ messages });
    front.setViewMode("project");
    messages = [message("error"), message("error")];

    front.render({ added: [], removed: [], messages });

    assert.equal(tileFor("warning").label.textContent, "0");
    assert.equal(tileFor("error").label.textContent, "2");
  });

  it("recounts a current snapshot reused by an older hub without deltas", () => {
    messages = [message("warning")];
    status.update();
    messages[0] = message("error");

    front.render({ messages });

    assert.equal(tileFor("warning").label.textContent, "0");
    assert.equal(tileFor("error").label.textContent, "1");
  });

  it("recounts if a removal delta refers to an empty severity bucket", () => {
    messages = [message("warning")];
    front.render({ messages });
    front.setViewMode("project");
    const error = message("error");
    messages = [error];

    front.render({ added: [error], removed: [message("info")], messages });

    assert.equal(tileFor("warning").label.textContent, "0");
    assert.equal(tileFor("error").label.textContent, "1");
    assert.equal(tileFor("info").label.textContent, "0");
  });

  it("takes current-file counts again after switching away from project mode", () => {
    const own = message("warning");
    messages = [own, message("error")];
    front.hub.getCurrentMessages = () => [own];
    front.render({ messages });
    front.setViewMode("project");
    assert.equal(tileFor("error").label.textContent, "1");

    front.setViewMode("file");

    assert.equal(tileFor("error").label.textContent, "0");
    assert.equal(tileFor("warning").label.textContent, "1");
  });

  it("accepts a replaced severity vocabulary of the same size", () => {
    messages = [message("constructor"), message("constructor")];
    const hub = fakeHub({ messages: () => messages });
    hub.getSeverities = () =>
      SEVERITIES.map((severity, index) =>
        index === 0 ? { ...severity, name: "constructor", label: "Constructor" } : severity,
      );

    front.attach(hub);

    assert.equal(tileFor("error"), undefined);
    assert.equal(tileFor("constructor").label.textContent, "2");
    assert.equal(tileFor("warning").label.textContent, "0");
  });

  describe("disabled file linting", () => {
    it("shows one disabled icon with no zero counters or X labels", () => {
      lintingDisabled = true;
      status.update();
      assert.deepEqual(visibleSeverities(), []);
      for (const { label } of status.counters) assert.equal(label.textContent, "0");
      assert.equal(status.stateIcon.hidden, false);
      assert.ok(status.stateIcon.classList.contains("icon-circle-slash"));
      assert.ok(!status.stateIcon.classList.contains("icon-checklist"));
      assert.ok(status.element.classList.contains("linting-disabled"));
      assert.ok(!status.element.classList.contains("diagnostics-status-unavailable"));
      assert.equal(
        tooltipTitle(),
        "File diagnostics: linting disabled for this file. Click to toggle the panel.",
      );
    });

    it("keeps severity colors beside the disabled file icon", () => {
      messages = [message("error"), message("hint")];
      front.render({ messages });
      lintingDisabled = true;
      status.update();

      assert.deepEqual(visibleSeverities(), ["error", "hint"]);
      assert.equal(tileFor("error").label.textContent, "1");
      assert.equal(tileFor("hint").label.textContent, "1");
      assert.ok(tileFor("error").counter.classList.contains("text-error"));
      assert.ok(tileFor("hint").counter.classList.contains("text-hint"));
      assert.equal(status.stateIcon.hidden, false);
      assert.ok(status.stateIcon.classList.contains("icon-circle-slash"));

      lintingDisabled = false;
      status.update();
      assert.equal(status.stateIcon.hidden, true);
      assert.ok(!status.stateIcon.classList.contains("icon-circle-slash"));
      assert.ok(!status.element.classList.contains("linting-disabled"));
      assert.ok(tileFor("error").counter.classList.contains("text-error"));
      assert.ok(tileFor("hint").counter.classList.contains("text-hint"));
    });

    it("keeps project counts and color independent of disabled linting in the active file", () => {
      messages = [message("error"), message("warning")];
      front.render({ messages });
      lintingDisabled = true;
      front.setViewMode("project");

      assert.deepEqual(visibleSeverities(), ["error", "warning"]);
      assert.ok(!status.element.classList.contains("linting-disabled"));
      assert.equal(status.stateIcon.hidden, true);
      assert.ok(tileFor("error").counter.classList.contains("text-error"));
      assert.ok(tileFor("warning").counter.classList.contains("text-warning"));
      assert.equal(tooltipTitle(), "Project diagnostics: 2 messages. Click to toggle the panel.");

      messages = [];
      front.render({ messages });
      assert.equal(status.stateIcon.hidden, false);
      assert.ok(status.stateIcon.classList.contains("icon-checklist"));
      assert.ok(!status.stateIcon.classList.contains("icon-circle-slash"));
      assert.equal(tooltipTitle(), "Project diagnostics: no messages. Click to toggle the panel.");
    });
  });

  describe("optional visibility", () => {
    beforeEach(() => {
      lumine.config.set("diagnostics.statusMode", false);
    });

    it("hides an empty enabled state and stays visible for hint-only messages", () => {
      assert.ok(status.element.classList.contains("diagnostics-status-hidden"));
      messages = [message("hint")];
      front.render({ messages });
      assert.ok(!status.element.classList.contains("diagnostics-status-hidden"));
      assert.deepEqual(visibleSeverities(), ["hint"]);
      assert.equal(status.stateIcon.hidden, true);

      messages = [];
      front.render({ messages });
      assert.ok(status.element.classList.contains("diagnostics-status-hidden"));
    });

    it("keeps disabled file linting visible but does not disable an empty project", () => {
      lintingDisabled = true;
      status.update();
      assert.ok(!status.element.classList.contains("diagnostics-status-hidden"));
      assert.ok(status.stateIcon.classList.contains("icon-circle-slash"));

      front.setViewMode("project");
      assert.ok(status.element.classList.contains("diagnostics-status-hidden"));
      assert.ok(!status.element.classList.contains("linting-disabled"));
    });
  });
});
