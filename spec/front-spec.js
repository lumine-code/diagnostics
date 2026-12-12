const { Front } = require("../lib/front");
const { fakeHub } = require("./fake-hub");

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
    expect(front.editor).toBeNull();
  });

  it("takes the editor from the hub when it is told", async () => {
    editor = await lumine.workspace.open("front-spec.js");

    front.setEditor();

    expect(front.editor).toBe(editor);
  });

  it("passes it on to whichever surfaces exist", async () => {
    const seen = [];
    front.status = { setEditor: (value) => seen.push(value), update: () => {} };
    editor = await lumine.workspace.open("front-spec.js");

    front.setEditor();

    expect(seen[seen.length - 1]).toBe(editor);
  });

  it("refreshes the surfaces and commands once for a burst of omissions and cancels on detach", () => {
    let paint;
    const request = spyOn(window, "requestAnimationFrame").and.callFake((callback) => {
      paint = callback;
      return 17;
    });
    const cancel = spyOn(window, "cancelAnimationFrame");
    const invalidateAvailability = spyOn(lumine.commands, "invalidateAvailability");
    const statusUpdate = jasmine.createSpy("status update");
    const panelUpdate = jasmine.createSpy("panel update");
    front.status = { update: statusUpdate, setEditor() {} };
    front.panel = { update: panelUpdate, setEditor() {} };
    let omitted = 0;
    front.hub.getCurrentOmittedCount = () => omitted;

    for (let index = 0; index < 10000; index++) {
      omitted++;
      front.scheduleOmissionUpdate();
    }

    expect(request).toHaveBeenCalledTimes(1);
    expect(statusUpdate).not.toHaveBeenCalled();
    expect(panelUpdate).not.toHaveBeenCalled();
    expect(invalidateAvailability).not.toHaveBeenCalled();
    expect(front.getOmittedCount()).toBe(10000);
    paint();
    expect(statusUpdate).toHaveBeenCalledTimes(1);
    expect(panelUpdate).toHaveBeenCalledTimes(1);
    expect(invalidateAvailability).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();

    front.scheduleOmissionUpdate();
    front.detach();
    expect(cancel).toHaveBeenCalledOnceWith(17);
    expect(front.getOmittedCount()).toBe(0);
    statusUpdate.calls.reset();
    panelUpdate.calls.reset();
    invalidateAvailability.calls.reset();
    paint();
    expect(statusUpdate).not.toHaveBeenCalled();
    expect(panelUpdate).not.toHaveBeenCalled();
    expect(invalidateAvailability).not.toHaveBeenCalled();
  });

  it("moves a pending omission refresh to the panel's new window", () => {
    function owner() {
      const callbacks = [];
      return {
        callbacks,
        requestAnimationFrame: jasmine.createSpy("owner request").and.callFake((callback) => {
          callbacks.push(callback);
          return 17;
        }),
        cancelAnimationFrame: jasmine.createSpy("owner cancel"),
      };
    }
    const first = owner();
    const second = owner();
    const element = { ownerDocument: { defaultView: first } };
    const update = jasmine.createSpy("panel update");
    front.panel = { element, update };

    front.scheduleOmissionUpdate();
    element.ownerDocument = { defaultView: second };
    front.scheduleOmissionUpdate();

    expect(first.cancelAnimationFrame).toHaveBeenCalledOnceWith(17);
    expect(second.requestAnimationFrame).toHaveBeenCalledTimes(1);
    first.callbacks[0](1);
    expect(update).not.toHaveBeenCalled();
    second.callbacks[0](2);
    expect(update).toHaveBeenCalledTimes(1);
    expect(second.cancelAnimationFrame).not.toHaveBeenCalled();
  });

  it("keeps cursor lookup optional for hubs with only the original handle", () => {
    expect(front.getMessagesAtPosition(null, { row: 0, column: 0 })).toBeNull();
  });

  it("forwards indexed cursor lookup without scanning messages itself", () => {
    const hub = fakeHub();
    const position = { row: 3, column: 2 };
    const messages = [{ key: "diagnostic" }];
    hub.getMessagesAtPosition = jasmine
      .createSpy("getMessagesAtPosition")
      .and.returnValue(messages);
    front.attach(hub);

    expect(front.getMessagesAtPosition(null, position)).toBe(messages);
    expect(hub.getMessagesAtPosition).toHaveBeenCalledOnceWith(null, position);
  });

  it("uses the attached backend for navigation and clearing and stops after detaching", () => {
    const hub = fakeHub();
    const next = spyOn(hub, "nextMessage").and.returnValue("next");
    const previous = spyOn(hub, "previousMessage").and.returnValue("previous");
    const clear = spyOn(hub, "clearMessages").and.returnValue("cleared");
    front.attach(hub);

    expect(front.nextMessage()).toBe("next");
    expect(front.previousMessage()).toBe("previous");
    expect(front.clearMessages()).toBe("cleared");
    front.detach();
    expect(front.nextMessage()).toBeUndefined();
    expect(front.previousMessage()).toBeUndefined();
    expect(front.clearMessages()).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
    expect(previous).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledTimes(1);
  });
});
