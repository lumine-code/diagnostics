const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Front } = require("../../lib/front");
const { fakeHub } = require("../../spec/fake-hub");

// What both surfaces read comes from the hub, and the hub answers about the
// active item from state it updates on the same workspace event a front end
// would subscribe to. So it must not subscribe: it is told.
describe("lib/front", () => {
  let front;
  let editor;

  beforeEach(() => {
    front = new Front();
    front.attach(fakeHub({ editor: () => lumine.workspace.getCenter().getActivePaneItem() }));
  });

  afterEach(() => {
    front.dispose();
    editor?.destroy();
  });

  it("does not follow the workspace on its own", async () => {
    editor = await lumine.workspace.open("front-spec.js");

    // The active item moved, and the hub would answer with it — but nothing has
    // said the hub has caught up, so neither has this.
    assert.equal(front.editor, null);
  });

  it("takes the editor from the hub when it is told", async () => {
    editor = await lumine.workspace.open("front-spec.js");

    front.setEditor();

    assert.equal(front.editor, editor);
  });

  it("passes it on to whichever surfaces exist", async () => {
    const seen = [];
    front.status = { setEditor: (value) => seen.push(value), update: () => {} };
    editor = await lumine.workspace.open("front-spec.js");

    front.setEditor();

    assert.equal(seen[seen.length - 1], editor);
  });

  it("refreshes the surfaces and commands once for a burst of omissions and cancels on detach", (t) => {
    let paint;
    const request = t.mock.method(window, "requestAnimationFrame", (callback) => {
      paint = callback;
      return 17;
    });
    const cancel = t.mock.method(window, "cancelAnimationFrame", () => {});
    const invalidateAvailability = t.mock.method(
      lumine.commands,
      "invalidateAvailability",
      () => {},
    );
    const statusUpdate = t.mock.fn();
    const panelUpdate = t.mock.fn();
    front.status = { update: statusUpdate, setEditor() {} };
    front.panel = { update: panelUpdate, setEditor() {} };
    let omitted = 0;
    front.hub.getCurrentOmittedCount = () => omitted;

    for (let index = 0; index < 10000; index++) {
      omitted++;
      front.scheduleOmissionUpdate();
    }

    assert.equal(request.mock.callCount(), 1);
    assert.equal(statusUpdate.mock.callCount(), 0);
    assert.equal(panelUpdate.mock.callCount(), 0);
    assert.equal(invalidateAvailability.mock.callCount(), 0);
    assert.equal(front.getOmittedCount(), 10000);
    paint();
    assert.equal(statusUpdate.mock.callCount(), 1);
    assert.equal(panelUpdate.mock.callCount(), 1);
    assert.equal(invalidateAvailability.mock.callCount(), 1);
    assert.equal(cancel.mock.callCount(), 0);

    front.scheduleOmissionUpdate();
    front.detach();
    assert.deepEqual(
      cancel.mock.calls.map((call) => call.arguments),
      [[17]],
    );
    assert.ok(front.getOmittedCount() === 0);
    statusUpdate.mock.resetCalls();
    panelUpdate.mock.resetCalls();
    invalidateAvailability.mock.resetCalls();
    paint();
    assert.equal(statusUpdate.mock.callCount(), 0);
    assert.equal(panelUpdate.mock.callCount(), 0);
    assert.equal(invalidateAvailability.mock.callCount(), 0);
  });

  it("moves a pending omission refresh to the panel's new window", (t) => {
    function owner() {
      const callbacks = [];
      return {
        callbacks,
        requestAnimationFrame: t.mock.fn((callback) => {
          callbacks.push(callback);
          return 17;
        }),
        cancelAnimationFrame: t.mock.fn(),
      };
    }
    const first = owner();
    const second = owner();
    const element = { ownerDocument: { defaultView: first } };
    const update = t.mock.fn();
    front.panel = { element, update };

    front.scheduleOmissionUpdate();
    element.ownerDocument = { defaultView: second };
    front.scheduleOmissionUpdate();

    assert.deepEqual(
      first.cancelAnimationFrame.mock.calls.map((call) => call.arguments),
      [[17]],
    );
    assert.equal(second.requestAnimationFrame.mock.callCount(), 1);
    first.callbacks[0](1);
    assert.equal(update.mock.callCount(), 0);
    second.callbacks[0](2);
    assert.equal(update.mock.callCount(), 1);
    assert.equal(second.cancelAnimationFrame.mock.callCount(), 0);
  });

  it("keeps cursor lookup optional for hubs with only the original handle", () => {
    assert.equal(front.getMessagesAtPosition(null, { row: 0, column: 0 }), null);
  });

  it("forwards indexed cursor lookup without scanning messages itself", (t) => {
    const hub = fakeHub();
    const position = { row: 3, column: 2 };
    const messages = [{ key: "diagnostic" }];
    hub.getMessagesAtPosition = t.mock.fn(() => messages);
    front.attach(hub);

    assert.equal(front.getMessagesAtPosition(null, position), messages);
    assert.deepEqual(
      hub.getMessagesAtPosition.mock.calls.map((call) => call.arguments),
      [[null, position]],
    );
  });

  it("uses the attached backend for navigation and clearing and stops after detaching", (t) => {
    const hub = fakeHub();
    const next = t.mock.method(hub, "nextMessage", () => "next");
    const previous = t.mock.method(hub, "previousMessage", () => "previous");
    const clear = t.mock.method(hub, "clearMessages", () => "cleared");
    front.attach(hub);

    assert.equal(front.nextMessage(), "next");
    assert.equal(front.previousMessage(), "previous");
    assert.equal(front.clearMessages(), "cleared");
    front.detach();
    assert.equal(front.nextMessage(), undefined);
    assert.equal(front.previousMessage(), undefined);
    assert.equal(front.clearMessages(), undefined);
    assert.equal(next.mock.callCount(), 1);
    assert.equal(previous.mock.callCount(), 1);
    assert.equal(clear.mock.callCount(), 1);
  });
});
