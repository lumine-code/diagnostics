const { Diagnostics } = require("../lib/diagnostics");
const { Front } = require("../lib/front");
const { normalize, fakeHub } = require("./fake-hub");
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
    jasmine.attachToDOM(panel.element);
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

  it("keeps the panel in the bottom dock", () => {
    expect(panel.getDefaultLocation()).toBe("bottom");
    expect(panel.getAllowedLocations()).toEqual(["bottom"]);
  });

  describe("the empty body", () => {
    const emptyMessage = () =>
      panel.element.querySelector(".panel-empty-state .background-message li")?.textContent;

    it("keeps the header and replaces the empty body as diagnostics arrive and clear", async () => {
      const header = panel.element.querySelector("thead");
      expect(emptyMessage()).toBe("No diagnostics in the active file");
      expect(header.contains(panel.element.querySelector(".panel-empty-state"))).toBeFalse();

      await publish(["warning"]);
      expect(emptyMessage()).toBeUndefined();
      expect(rowsInOrder()).toEqual(["Warning"]);

      await publish([]);
      expect(emptyMessage()).toBe("No diagnostics in the active file");
      expect(panel.element.querySelector("thead")).toBe(header);
      expect(header.querySelector(".data-table-sort").disabled).toBeFalse();
    });

    it("distinguishes filtered messages from a scope that has no diagnostics", async () => {
      await publish(["warning"]);
      panel.toggleVisibility("warning");
      await panel.update();
      expect(emptyMessage()).toBe("No diagnostics match the selected filters");

      panel.toggleVisibility("warning");
      await panel.update();
      expect(emptyMessage()).toBeUndefined();

      front.hub.getCurrentMessages = () => [];
      await panel.update();
      expect(emptyMessage()).toBe("No diagnostics in the active file");
      front.setViewMode("project");
      await panel.update();
      expect(emptyMessage()).toBeUndefined();

      await publish([]);
      expect(emptyMessage()).toBe("No diagnostics in the project");
    });

    it("reports omissions for the selected scope without adding a diagnostic row", async () => {
      const notice = () => panel.element.querySelector(".diagnostics-omitted")?.textContent;
      front.hub.getOmittedCount = () => 27;
      front.hub.getCurrentOmittedCount = () => 1;
      await panel.update();
      expect(emptyMessage()).toBe("No diagnostics were retained");
      expect(notice()).toBe("1 diagnostic omitted by report limits");
      expect(rowsInOrder()).toEqual([]);

      front.setViewMode("project");
      await publish(["warning"]);
      expect(notice()).toBe("27 diagnostics omitted by report limits");
      expect(rowsInOrder()).toEqual(["Warning"]);

      front.hub.getOmittedCount = () => 0;
      await panel.update();
      expect(notice()).toBeUndefined();
    });

    it("does not mistake an off-screen render window for an empty diagnostic set", async () => {
      await publish(["error"]);
      panel.element.style.display = "none";
      await panel.update();
      expect(rowsInOrder()).toEqual([]);
      expect(emptyMessage()).toBeUndefined();

      panel.element.style.display = "";
      await panel.update();
      expect(rowsInOrder()).toEqual(["Error"]);
      expect(emptyMessage()).toBeUndefined();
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
      expect(focusedRows()).toBe(0);

      panel._moveFocus(-1);
      await panel.update();
      expect(focusedText()).toBe("info at 2");

      panel._setFocusedMessage(null);
      panel._moveFocus(1);
      await panel.update();
      expect(focusedText()).toBe("error at 0");
    });

    it("tracks the message itself through a refresh, and dies with it", async () => {
      await publish(["error", "warning", "info"]);
      panel._moveFocus(1);
      await panel.update();
      const focused = panel._focusedMessage;
      expect(focused.excerpt).toBe("error at 0");

      // A refresh that keeps the message keeps the cursor on it.
      messages = [messages[1], messages[0]];
      await panel.update();
      expect(panel._focusedMessage).toBe(focused);
      expect(focusedText()).toBe("error at 0");

      // One that drops the message drops the cursor's row with it.
      messages = messages.filter((candidate) => candidate !== focused);
      await panel.update();
      expect(focusedRows()).toBe(0);
    });

    it("confirm needs a cursor, reveals the message, and drops the cursor", async () => {
      const revealed = [];
      front.revealMessage = (message) => revealed.push(message.excerpt);
      await publish(["error", "warning"]);

      panel._confirmFocused();
      expect(revealed).toEqual([]);

      panel._moveFocus(1);
      panel._confirmFocused();
      await panel.update();
      expect(revealed).toEqual(["error at 0"]);
      expect(focusedRows()).toBe(0);
    });

    it("reveals the actual scrollport once when a focused row is confirmed without scrolling", async () => {
      await publish(["error", "warning"]);
      panel._setFocusedMessage(messages[0]);
      await panel.update();
      const scrollport = panel.refs.scrollport;
      const position = [scrollport.scrollTop, scrollport.scrollLeft];
      const reveal = spyOn(lumine.scrollbars, "reveal");
      const navigate = spyOn(front, "revealMessage");

      await lumine.commands.dispatch(panel.element, "core:confirm");
      await panel.update();

      expect(navigate).toHaveBeenCalledOnceWith(messages[0]);
      expect(reveal).toHaveBeenCalledOnceWith(scrollport);
      expect([scrollport.scrollTop, scrollport.scrollLeft]).toEqual(position);
    });

    it("does not reveal for an unfocused confirmation, a table header, or sorting", async () => {
      await publish(["error", "warning"]);
      const reveal = spyOn(lumine.scrollbars, "reveal");
      const navigate = spyOn(front, "revealMessage");

      await lumine.commands.dispatch(panel.element, "core:confirm");
      panel._setFocusedMessage(messages[0]);
      await panel.update();
      const header = panel.element.querySelector(".data-table-sort");
      await lumine.commands.dispatch(header, "core:confirm");
      header.click();
      await panel.update();

      expect(navigate).not.toHaveBeenCalled();
      expect(reveal).not.toHaveBeenCalled();
    });

    it("leaving the panel drops the cursor", async () => {
      await publish(["error", "warning"]);
      panel._moveFocus(1);
      await panel.update();
      expect(focusedRows()).toBe(1);

      panel.element.dispatchEvent(new FocusEvent("focusout", { relatedTarget: null }));
      await panel.update();
      expect(focusedRows()).toBe(0);
    });

    it("keeps focus on the latest object for an unchanged diagnostic key", async () => {
      await publish(["error", "warning"]);
      panel._setFocusedMessage(messages[0]);
      await panel.update();
      const original = messages[0];
      const replacement = { ...original, description: "latest details" };
      messages = [replacement, messages[1]];
      front.render({ added: [], removed: [], updated: [replacement], messages });
      await panel.update();

      expect(panel._focusedMessage).toBe(replacement);
      expect(focusedText()).toBe(original.excerpt);
      expect(
        panel.element.querySelector(".diagnostics-row.focused .diagnostics-detail").textContent,
      ).toBe("latest details");
      const reveal = spyOn(front, "revealMessage");
      panel._confirmFocused();
      expect(reveal).toHaveBeenCalledOnceWith(replacement);
    });

    it("drops keyboard focus when its message is filtered out", async () => {
      await publish(["error", "warning"]);
      panel._setFocusedMessage(messages[0]);
      await panel.update();

      panel.toggleVisibility("error");
      await panel.update();

      expect(panel._focusedMessage).toBeNull();
      const reveal = spyOn(front, "revealMessage");
      panel._confirmFocused();
      expect(reveal).not.toHaveBeenCalled();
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

    it("does not read other diagnostic ranges during a cursor update", async () => {
      messages = normalize(Array.from({ length: 2000 }, (_, row) => message("warning", row)));
      const target = messages[1];
      const query = jasmine.createSpy("getMessagesAtPosition").and.returnValue([target]);
      front.hub.getMessagesAtPosition = query;
      const reads = messages.map((entry) => {
        const read = jasmine.createSpy("displayRange").and.throwError("range scanned");
        Object.defineProperty(entry.location, "displayRange", { get: read });
        return read;
      });
      front.setEditor();
      front.render({ messages });
      await panel.update();
      query.calls.reset();

      panel._updateCurrentRowHighlight();

      expect(query).toHaveBeenCalledOnceWith(editor, editor.getCursorBufferPosition());
      expect(reads.every((read) => read.calls.count() === 0)).toBe(true);
      expect(currentMessage()).toBe(target);
    });

    it("takes the first visible candidate in the selected sort order", async () => {
      messages = normalize([message("warning", 1), message("error", 1)]);
      const [warning, error] = messages;
      front.hub.getMessagesAtPosition = () => [warning, error];
      front.setEditor();
      front.render({ messages });
      await panel.update();
      expect(currentMessage()).toBe(error);

      panel.setSortMethod("severity");
      await panel.update();
      expect(currentMessage()).toBe(warning);

      panel.toggleVisibility("warning");
      await panel.update();
      expect(currentMessage()).toBe(error);
      panel.toggleVisibility("error");
      await panel.update();
      expect(currentMessage()).toBeNull();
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

      expect(currentMessage()).toBe(own);
      expect(panel._currentRowIndex).toBe(1);
    });

    it("accepts an empty indexed result without falling back to range scans", async () => {
      messages = normalize([message("warning", 1)]);
      front.hub.getMessagesAtPosition = () => [];
      const range = jasmine.createSpy("displayRange").and.throwError("fallback scanned");
      Object.defineProperty(messages[0].location, "displayRange", { get: range });
      front.setEditor();
      front.render({ messages });
      await panel.update();

      expect(currentMessage()).toBeNull();
      expect(range).not.toHaveBeenCalled();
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

      expect(currentMessage()).toBe(own);
    });
  });

  describe("the filter header", () => {
    it("renders one checkbox per severity, in precedence order, all checked", () => {
      const labels = Array.from(panel.element.querySelectorAll(".input-label"));
      expect(labels.map((label) => label.className)).toEqual([
        "input-label error",
        "input-label warning",
        "input-label info",
        "input-label hint",
      ]);
      expect(labels.every((label) => label.querySelector("input").checked)).toBe(true);
      expect(lumine.tooltips.findTooltips(labels[3])[0].getTitle()).toBe("Toggle Hint messages");
      expect(labels[3].title).toBe("");
      expect(labels[3].querySelector("input").getAttribute("aria-label")).toBe(
        "Toggle Hint messages",
      );
    });

    it("reuses native header tooltips through updates and disposes removed controls and the panel", async () => {
      const navigation = panel.element.querySelector(".diagnostics-navigation");
      const [tooltip] = lumine.tooltips.findTooltips(navigation);
      expect(tooltip.getTitle()).toBe("Previous Diagnostic");
      await publish(["warning", "error"]);
      await panel.update();
      expect(lumine.tooltips.findTooltips(navigation)).toEqual([tooltip]);

      const filters = Array.from(panel.element.querySelectorAll(".input-label"));
      const removed = filters.at(-1);
      const hub = fakeHub({ messages: () => messages });
      hub.getSeverities = () => front.severities.records.slice(0, -1);
      front.attach(hub);
      await panel.update();
      expect(lumine.tooltips.findTooltips(removed)).toEqual([]);
      expect(lumine.tooltips.findTooltips(navigation)).toEqual([tooltip]);

      await panel.destroy();
      expect(lumine.tooltips.findTooltips(navigation)).toEqual([]);
      panel = {};
    });

    it("hides only the severity that was toggled off", async () => {
      await publish(["error", "hint", "warning"]);
      expect(rowsInOrder().length).toBe(3);

      panel.toggleVisibility("hint");
      await panel.update();
      expect(rowsInOrder()).toEqual(["Error", "Warning"]);

      panel.toggleVisibility("hint");
      await panel.update();
      expect(rowsInOrder().length).toBe(3);
    });

    it("shows everything by default", () => {
      expect(panel.hiddenSeverities.size).toBe(0);
      expect(panel.isSeverityVisible("hint")).toBe(true);
      expect(panel.isSeverityVisible("boom")).toBe(true);
    });
  });

  describe("the severity sort", () => {
    it("orders error, warning, info, hint", async () => {
      await publish(["hint", "info", "error", "warning"]);
      expect(rowsInOrder()).toEqual(["Error", "Warning", "Info", "Hint"]);
    });

    // The severityOrder literal this replaced produced NaN for an unknown
    // severity, which silently scrambled the whole table.
    it("puts an unknown severity last instead of scrambling the order", async () => {
      await publish(["boom", "hint", "error"]);
      expect(rowsInOrder()).toEqual(["Error", "Hint", "boom"]);
    });
  });

  describe("the sortable table headers", () => {
    const headers = () => Array.from(panel.element.querySelectorAll("thead th"));

    it("exposes the active direction and sorts a new column ascending first", async () => {
      await publish(["warning", "error"]);
      expect(headers().map((header) => header.getAttribute("scope"))).toEqual([
        "col",
        "col",
        "col",
        "col",
      ]);
      expect(headers().map((header) => header.getAttribute("aria-sort"))).toEqual([
        "ascending",
        "none",
        "none",
        null,
      ]);

      const position = headers()[2].querySelector("button");
      position.click();
      await panel.update();
      expect(headers()[2].getAttribute("aria-sort")).toBe("ascending");
      expect(rowsInOrder()).toEqual(["Warning", "Error"]);
      position.click();
      await panel.update();
      expect(headers()[2].getAttribute("aria-sort")).toBe("descending");
      expect(rowsInOrder()).toEqual(["Error", "Warning"]);
      expect(headers()[0].getAttribute("aria-sort")).toBe("none");
      expect(headers()[3].querySelector(".data-table-sort")).toBeNull();
    });

    it("keeps header commands from confirming or cancelling a diagnostic row", async () => {
      await publish(["warning", "error"]);
      panel._moveFocus(1);
      await panel.update();
      const button = headers()[0].querySelector("button");
      const confirm = spyOn(panel, "_confirmFocused");
      const cancel = spyOn(panel, "_cancelFocus");

      lumine.commands.dispatch(button, "core:confirm");
      lumine.commands.dispatch(button, "core:cancel");
      expect(confirm).not.toHaveBeenCalled();
      expect(cancel).not.toHaveBeenCalled();

      lumine.commands.dispatch(panel.element, "core:confirm");
      lumine.commands.dispatch(panel.element, "core:cancel");
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledTimes(1);
    });

    jasmine.itWithDocumentFocus(
      "sorts with native Enter and keeps focus on the header",
      async () => {
        jasmine.useRealClock();
        const bindings = [
          lumine.keymaps.add(
            "diagnostics-sort-core-spec",
            lumine.keymaps.readKeymap(
              path.join(lumine.application.getResourcePath(), "keymaps", "base.json"),
            ),
          ),
          lumine.keymaps.add(
            "diagnostics-sort-panel-spec",
            lumine.keymaps.readKeymap(require.resolve("../keymaps/main.jsonc")),
          ),
        ];
        try {
          await publish(["warning", "error"]);
          const button = headers()[2].querySelector("button");
          const confirm = spyOn(panel, "_confirmFocused");
          button.focus();

          for (const type of ["keyDown", "char", "keyUp"]) {
            await ipcRenderer.invoke("lumine:window", "sendInputEvent", {
              type,
              keyCode: "Enter",
            });
          }
          await conditionPromise(() => headers()[2].getAttribute("aria-sort") === "ascending");

          expect(rowsInOrder()).toEqual(["Warning", "Error"]);
          expect(document.activeElement).toBe(button);
          expect(confirm).not.toHaveBeenCalled();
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

    it("keeps the diagnostic summary and its original source distinct from the row target", async () => {
      const open = spyOn(lumine.workspace, "open").and.resolveTo();
      const reveal = spyOn(front, "revealMessage");
      const diagnostic = sofistikDiagnostic();
      await publishOne(diagnostic);

      expect(excerpt().textContent.trim()).toBe(diagnostic.excerpt);
      expect(cell().querySelector(".diagnostics-code").textContent).toBe("G012");
      expect(cell().querySelector(".diagnostics-detail-toggle")).toBeNull();
      expect(cell().textContent).not.toContain(projectPath);
      expect(panel.element.querySelector(".diagnostics-position").textContent).toContain("1016:1");

      const origin = cell().querySelector("button.diagnostics-related-location");
      expect(origin.textContent.trim()).toBe("[c] main.dat:722:1");
      altClick(origin);
      await panel.update();
      expect(open).toHaveBeenCalledOnceWith(mainFile, {
        initialLine: 721,
        initialColumn: 0,
        pending: true,
      });
      expect(reveal).not.toHaveBeenCalled();
      expect(details()).toBeNull();

      excerpt().click();
      expect(reveal).toHaveBeenCalledOnceWith(messages[0]);
    });

    it("copies Ruff details without serializing the open editor buffer", async () => {
      const editor = await lumine.workspace.open("example.py");
      try {
        const buffer = editor.getBuffer();
        const file = editor.getPath();
        const position = new Range([0, 9], [0, 36]);
        const copy = spyOn(lumine.clipboard, "write");
        await publishOne({
          linterName: "Ruff Language Server",
          severity: "warning",
          excerpt: "Unnecessary dict comprehension for iterable; use `dict.fromkeys` instead",
          code: "C420",
          source: "Ruff",
          location: { file, buffer, position },
        });

        await lumine.commands.dispatch(excerpt(), "diagnostics:copy-details");

        const details = JSON.parse(copy.calls.mostRecent().args[0]);
        expect(details.code).toBe("C420");
        expect(details.location.file).toBe(file);
        expect(Range.fromObject(details.location.position)).toEqual(position);
        expect(details.location.buffer).toBeUndefined();
        expect(messages[0].location.buffer).toBe(buffer);
      } finally {
        editor.destroy();
      }
    });

    it("copies public fields without following provider objects or live markers", async () => {
      const diagnostic = sofistikDiagnostic();
      const copy = spyOn(lumine.clipboard, "write");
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

      const result = JSON.parse(copy.calls.mostRecent().args[0]);
      expect(result.location.cell).toBe(3);
      expect(result.relatedInformation[0].location.file).toBe(mainFile);
      expect(result.solutions[0].replaceWith).toBe("fixed");
      expect(result.key).toBeUndefined();
      expect(result.extension).toBeUndefined();
    });

    it("copies the same lazy description as text and in JSON", async () => {
      const description = jasmine.createSpy("description").and.resolveTo("long form");
      const copy = spyOn(lumine.clipboard, "write");
      await publishOne({ description, code: 0 });
      await lumine.commands.dispatch(excerpt(), "diagnostics:copy-details");
      const result = JSON.parse(copy.calls.mostRecent().args[0]);
      expect(result.description).toBe("long form");
      expect(result.code).toBe(0);
      await lumine.commands.dispatch(excerpt(), "diagnostics:copy-description");
      expect(copy).toHaveBeenCalledWith("error at 0\n\nlong form");
      expect(description).toHaveBeenCalledTimes(1);
    });

    it("keeps a newer copy when an earlier description arrives late", async () => {
      const pending = Promise.withResolvers();
      const copy = spyOn(lumine.clipboard, "write");
      await publishOne({ description: () => pending.promise });
      const first = lumine.commands.dispatch(excerpt(), "diagnostics:copy-details");
      await publishOne({ excerpt: "latest" });
      await lumine.commands.dispatch(excerpt(), "diagnostics:copy-description");
      pending.resolve("late");
      await first;
      expect(copy).toHaveBeenCalledOnceWith("latest");
    });

    for (const command of ["copy-description", "copy-details"]) {
      it(`reports a rejected clipboard write from ${command}`, async () => {
        spyOn(lumine.clipboard, "write").and.rejectWith(new Error("Clipboard busy"));
        spyOn(lumine.notifications, "addWarning");
        await publishOne({});
        await lumine.commands.dispatch(excerpt(), `diagnostics:${command}`);
        expect(lumine.notifications.addWarning).toHaveBeenCalledOnceWith(
          "Unable to copy the diagnostic.",
          { detail: "Clipboard busy", dismissable: true },
        );
      });
    }

    it("opens full details from a row command and returns to the same table with Back", async () => {
      spyOn(lumine.project, "relativizePath").and.callFake((file) => [
        projectPath,
        path.relative(projectPath, file),
      ]);
      const open = spyOn(lumine.workspace, "open").and.resolveTo();
      const reveal = spyOn(front, "revealMessage");
      const diagnostic = sofistikDiagnostic();
      await publishOne(diagnostic);
      const list = table();
      await lumine.commands.dispatch(excerpt(), "diagnostics:open-details");
      await panel.update();

      const region = details();
      expect(list.hidden).toBeTrue();
      expect(region.closest("tbody")).toBeNull();
      expect(region.textContent).toContain(diagnostic.excerpt);
      expect(region.textContent).toContain("Original preprocessor source.");
      expect(region.textContent).toContain("Preprocessor parameter definition.");
      expect(region.textContent).not.toContain(projectPath);
      const related = Array.from(region.querySelectorAll("button.diagnostics-related-location"));
      expect(related.map((link) => link.textContent.trim().replaceAll("\\", "/"))).toEqual([
        "[c] main.dat:722:1",
        "includes/loads.dat:21:3",
      ]);
      related[1].click();
      expect(open).toHaveBeenCalledOnceWith(includeFile, {
        initialLine: 20,
        initialColumn: 2,
        pending: true,
      });
      expect(reveal).not.toHaveBeenCalled();

      expect(back().getAttribute("aria-label")).toBe("Back to diagnostics");
      back().click();
      await panel.update();
      expect(details()).toBeNull();
      expect(table()).toBe(list);
      expect(list.hidden).toBeFalse();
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

      expect(table().hidden).toBeTrue();
      expect(details().querySelector(".diagnostics-message-details-description").textContent).toBe(
        description,
      );
      const related = details().querySelector(".diagnostics-message-details-related li");
      expect(related.textContent).toContain("Generated source.");
      expect(related.textContent).toContain(uri);
      expect(related.querySelector("a, button")).toBeNull();
    });

    it("renders zero as a structured diagnostic code", async () => {
      await publishOne({ code: 0 });
      expect(cell().querySelector(".diagnostics-code").textContent).toBe("0");
    });

    it("fits the SOFiSTiK excerpt and fills the dock with details until Back restores the row", async () => {
      const stylesheet = lumine.themes.requireStylesheet(require.resolve("../styles/main.css"));
      try {
        panel.element.style.width = "700px";
        panel.element.style.height = "160px";
        await publishOne(sofistikDiagnostic());

        const rowHeight = cell().closest("tr").getBoundingClientRect().height;
        expect(excerpt().clientWidth).toBeGreaterThan(0);
        expect(excerpt().scrollWidth).toBeLessThanOrEqual(excerpt().clientWidth);

        altClick(excerpt());
        await panel.update();

        expect(table().getBoundingClientRect().height).toBe(0);
        const panelBounds = panel.element.getBoundingClientRect();
        const detailsBounds = details().getBoundingClientRect();
        expect(detailsBounds.height).toBeGreaterThan(panelBounds.height - rowHeight);
        expect(detailsBounds.bottom).toBeLessThanOrEqual(panelBounds.bottom);

        back().click();
        await panel.update();
        expect(cell().closest("tr").getBoundingClientRect().height).toBe(rowHeight);
        expect(details()).toBeNull();
      } finally {
        stylesheet.dispose();
      }
    });

    it("renders the excerpt beside a string description", async () => {
      await publishOne({ description: "Ruff: F401" });
      expect(cell().querySelector(".diagnostics-excerpt").textContent.trim()).toBe("error at 0");
      const detail = cell().querySelector(".diagnostics-detail");
      expect(detail.textContent).toBe("Ruff: F401");
      expect(detail.title).toBe("Ruff: F401");
    });

    it("renders only the excerpt when the message has no long form", async () => {
      await publishOne({});
      expect(cell().querySelector(".diagnostics-excerpt").textContent.trim()).toBe("error at 0");
      expect(cell().querySelector(".diagnostics-detail")).toBeNull();
      expect(cell().querySelector(".diagnostics-more-info")).toBeNull();
    });

    it("resolves a lazy description on opening details and returns to the list with Escape", async () => {
      let calls = 0;
      await publishOne({
        description: () => {
          calls++;
          return Promise.resolve("the long form");
        },
      });
      expect(calls).toBe(0);
      expect(cell().querySelector(".diagnostics-detail")).toBeNull();

      altClick(excerpt());
      await settle();

      expect(calls).toBe(1);
      expect(details().textContent).toContain("the long form");

      await lumine.commands.dispatch(back(), "core:cancel");
      await panel.update();
      expect(details()).toBeNull();
      expect(table().hidden).toBeFalse();
    });

    it("opens the message url externally instead of revealing the message", async () => {
      spyOn(lumine.shell, "openExternal").and.resolveTo();
      const reveal = spyOn(front, "revealMessage");
      await publishOne({ url: "https://docs.astral.sh/ruff/rules/unused-import" });

      cell().querySelector(".diagnostics-more-info").click();

      expect(lumine.shell.openExternal).toHaveBeenCalledWith(
        "https://docs.astral.sh/ruff/rules/unused-import",
      );
      expect(reveal).not.toHaveBeenCalled();
    });

    it("does not render an unsupported provider URL", async () => {
      await publishOne({ url: "javascript:alert(1)" });

      expect(cell().querySelector(".diagnostics-more-info")).toBeNull();
    });

    it("reports a failure to open provider documentation", async () => {
      const error = new Error("no browser");
      spyOn(lumine.shell, "openExternal").and.rejectWith(error);
      spyOn(lumine.notifications, "addWarning");
      await publishOne({ url: "https://example.com/rule" });

      cell().querySelector(".diagnostics-more-info").click();
      await conditionPromise(() => lumine.notifications.addWarning.calls.any());

      expect(lumine.notifications.addWarning).toHaveBeenCalledWith(
        "Unable to open the linter documentation.",
        { detail: error.message, dismissable: true },
      );
    });
  });

  it("labels a row of unknown severity with its raw name, not undefined", async () => {
    await publish(["boom"]);
    const row = panel.element.querySelector(".diagnostics-row");
    expect(row.classList.contains("unknown")).toBe(true);
    expect(row.querySelector(".diagnostics-severity").textContent).toBe("boom");
  });

  it("uses the command target regardless of the previous context click", async () => {
    await publish(["error", "warning"]);
    const [first, second] = panel.element.querySelectorAll(".diagnostics-excerpt");
    const copy = spyOn(lumine.clipboard, "write");
    first.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    await lumine.commands.dispatch(second, "diagnostics:copy-description");
    expect(copy).toHaveBeenCalledOnceWith("warning at 1");
    copy.calls.reset();
    await lumine.commands.dispatch(second, "diagnostics:copy-details");
    expect(JSON.parse(copy.calls.mostRecent().args[0]).excerpt).toBe("warning at 1");
    expect(lumine.commands.canDispatch(panel.element, "diagnostics:copy-details")).toBeFalse();
  });

  for (const reuseArray of [false, true]) {
    it(`retires a stale menu target after replacing a message in a ${reuseArray ? "reused" : "new"} array`, async () => {
      await publish(["error"]);
      const old = panel.element.querySelector(".diagnostics-row");
      const copy = spyOn(lumine.clipboard, "write");
      const replacement = { ...messages[0], description: "Replacement" };
      if (reuseArray) messages[0] = replacement;
      else messages = [replacement];
      front.render({ messages });

      for (const command of ["open-details", "copy-details", "copy-description"])
        expect(lumine.commands.canDispatch(old, `diagnostics:${command}`)).toBeFalse();
      await panel.update();
      expect(old.isConnected).toBeFalse();
      expect(lumine.commands.canDispatch(old, "diagnostics:copy-details")).toBeFalse();
      const current = panel.element.querySelector(".diagnostics-row");
      await lumine.commands.dispatch(current, "diagnostics:copy-description");
      expect(copy).toHaveBeenCalledOnceWith("error at 0\n\nReplacement");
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
      stylesheet = lumine.themes.requireStylesheet(require.resolve("../styles/main.css"));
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
      expect(rows().length).toBeGreaterThan(0);
      expect(rows().length).toBeLessThan(200);
    });

    it("keeps the scroll height of the whole list", () => {
      const rowHeight = panel._rowHeight;
      expect(rowHeight).toBeGreaterThan(0);
      // scrollHeight rounds to pixels; spacers retain fractional row heights.
      // The header is not part of the scrolling area.
      expect(Math.abs(scrollContainer().scrollHeight - TOTAL * rowHeight)).toBeLessThan(rowHeight);
    });

    it("measures fractional row heights without rounding every spacer", () => {
      panel._rowHeight = 0;
      const row = rows()[0];
      const bounds = row.getBoundingClientRect();
      spyOn(row, "getBoundingClientRect").and.returnValue({ ...bounds, height: 25.375 });

      expect(panel._measureRowHeight()).toBe(25.375);
    });

    it("rebuilds virtual spacers when the theme changes row height alone", async () => {
      const table = panel.element.querySelector("table");
      const previousHeight = panel._rowHeight;
      const height = previousHeight + 9;
      table.style.setProperty("--data-grid-row-height", `${height}px`);

      await conditionPromise(() => panel._rowHeight === height);
      await panel.update();

      expect(rows()[0].getBoundingClientRect().height).toBe(height);
      expect(Math.abs(scrollContainer().scrollHeight - TOTAL * height)).toBeLessThan(height);
      scrollContainer().scrollTop = 4000 * height;
      await panel.update();
      expect(renderedIndices()).toContain(4000);
      expect(rows().length).toBeLessThan(200);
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
      expect(height).toBeGreaterThanOrEqual(35);
      expect(getComputedStyle(cell).fontSize).toBe("20px");
      expect(cell.scrollHeight).toBeLessThanOrEqual(cell.clientHeight);
      expect(Math.abs(scrollContainer().scrollHeight - TOTAL * height)).toBeLessThan(height);
      expect(rows().length).toBeLessThan(200);
    });

    it("keeps a render window inside a list that shrinks below its old scroll position", async () => {
      scrollContainer().scrollTop = 8000 * panel._rowHeight;
      await panel.update();
      messages = messages.slice(0, 103);
      front.render({ messages });
      await panel.update();
      await panel.update();

      expect(panel._window.start).toBeLessThan(panel._window.end);
      expect(panel._window.end).toBeLessThanOrEqual(messages.length);
      expect(renderedIndices()).toContain(102);
      expect(scrollContainer().scrollHeight).toBeLessThan((messages.length + 1) * panel._rowHeight);
    });

    it("keeps a fast wheel-sized jump covered until the next render", () => {
      const container = scrollContainer();
      container.scrollTop = 800;
      const bounds = container.getBoundingClientRect();
      const rendered = rows();

      expect(rendered[0].getBoundingClientRect().top).toBeLessThanOrEqual(bounds.top);
      expect(rendered[rendered.length - 1].getBoundingClientRect().bottom).toBeGreaterThanOrEqual(
        bounds.bottom,
      );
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
      expect(heights[1]).toBe(heights[0]);
      expect(heights[0]).toBeLessThan(35);
    });

    it("renders the rows around wherever it has been scrolled to", async () => {
      const rowHeight = panel._rowHeight;
      scrollContainer().scrollTop = 2000 * rowHeight;
      await panel.update();

      const indices = renderedIndices();
      expect(indices[0]).toBeLessThanOrEqual(2000);
      expect(indices[indices.length - 1]).toBeGreaterThanOrEqual(2000);
      expect(indices.length).toBeLessThan(200);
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
      expect(details.textContent).toContain("error at 2000");
      panel.element.querySelector("button.diagnostics-back-to-list").click();
      await panel.update();

      expect(container.closest("table").hidden).toBeFalse();
      expect(container.scrollTop).toBe(scrollTop);
      expect(renderedIndices()).toContain(2000);
      expect(renderedIndices().length).toBeLessThan(200);
    });

    it("does not re-render for a scroll that does not change the window", () => {
      const update = spyOn(panel, "update").and.callThrough();
      panel._onScroll();

      expect(update).not.toHaveBeenCalled();
    });

    it("reuses the rendered block for small wheel steps", async () => {
      scrollContainer().scrollTop = 100 * panel._rowHeight;
      await panel.update();
      const update = spyOn(panel, "update").and.callThrough();

      scrollContainer().scrollTop = 104 * panel._rowHeight;
      panel._onScroll();

      expect(update).not.toHaveBeenCalled();
    });

    it("preserves overlapping row nodes and their positions across scroll blocks", async () => {
      const container = scrollContainer();
      const rowAt = (index) =>
        container.querySelector(`.diagnostics-row[data-visible-index="${index}"]`);
      const row = rowAt(40);
      const excerpt = row.querySelector(".diagnostics-excerpt");
      const content = excerpt.firstChild;
      const documentTop = row.getBoundingClientRect().top + container.scrollTop;

      // Crossing this boundary adds a leading spacer and removes the first ten
      // rows. The rows both windows contain must keep their painted contents.
      container.scrollTop = 50 * panel._rowHeight;
      await panel.update();

      expect(rowAt(40)).toBe(row);
      expect(row.querySelector(".diagnostics-excerpt")).toBe(excerpt);
      expect(excerpt.firstChild).toBe(content);
      expect(
        Math.abs(row.getBoundingClientRect().top + container.scrollTop - documentTop),
      ).toBeLessThan(1);

      container.scrollTop = 0;
      await panel.update();

      expect(rowAt(40)).toBe(row);
      expect(excerpt.firstChild).toBe(content);
    });

    it("mounts the wheel frame synchronously and skips the duplicate native notification", () => {
      const render = spyOn(panel, "render").and.callThrough();
      scrollContainer().scrollTop = 3000 * panel._rowHeight;
      panel._onScroll(true);
      expect(renderedIndices()).toContain(3000);
      panel._onScroll();
      expect(render).toHaveBeenCalledTimes(1);
    });

    it("re-renders for a scroll that does change the window", () => {
      const update = spyOn(panel, "update").and.callThrough();
      scrollContainer().scrollTop = 2000 * panel._rowHeight;
      panel._onScroll();

      expect(update).toHaveBeenCalled();
    });

    it("scrolls a row far down the list into view without measuring it", () => {
      panel._scrollIndexIntoView(4000);

      const expected = 4000 * panel._rowHeight;
      expect(scrollContainer().scrollTop).toBeGreaterThan(expected - panel._rowHeight * 20);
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
      expect(large).toBeLessThan(small * 8 + 100);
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
      expect(current).not.toBeNull();
      expect(parseInt(current.dataset.visibleIndex, 10)).toBe(2000);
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
        expect(panel._currentMessage()).toBe(messages[2000]);

        for (const row of [4000, 0]) {
          scrollContainer().scrollTop = row * panel._rowHeight;
          const scrollTop = scrollContainer().scrollTop;
          panel._onScroll();
          await panel.update();

          expect(scrollContainer().scrollTop).toBe(scrollTop);
          expect(renderedIndices()).not.toContain(2000);
          expect(panel._currentRowIndex).toBe(2000);
          expect(panel._currentMessage()).toBe(messages[2000]);
          expect(panel.element.querySelector(".diagnostics-row.current")).toBeNull();
        }

        scrollContainer().scrollTop = 2000 * panel._rowHeight;
        panel._onScroll();
        await panel.update();

        expect(panel._currentMessage()).toBe(messages[2000]);
        expect(panel.element.querySelector(".diagnostics-row.current")?.dataset.visibleIndex).toBe(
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
        window.advanceClock(100);
        await panel.update();

        const container = scrollContainer();
        const rowTop = 2500 * panel._rowHeight;
        expect(container.scrollTop).toBeLessThanOrEqual(rowTop);
        expect(container.scrollTop + container.clientHeight).toBeGreaterThanOrEqual(
          rowTop + panel._rowHeight,
        );
        expect(panel._currentMessage()).toBe(messages[2500]);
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
        expect(panel.element.querySelector(".diagnostics-row.current")).toBeNull();

        panel._moveFocus(1);
        await panel.update();

        expect(panel._focusedMessage).toBe(messages[2001]);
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
      expect(rowCount()).toBe(3);

      panel.element.remove();
      await panel.update();

      expect(rowCount()).toBe(0);
    });

    it("renders no rows while an ancestor is hiding it", async () => {
      await publish(["error", "warning"]);
      panel.element.style.display = "none";
      await panel.update();
      expect(rowCount()).toBe(0);

      panel.element.style.display = "";
      await panel.update();
      expect(rowCount()).toBe(2);
    });

    it("does not sort the list it is not rendering", async () => {
      await publish(["error", "warning"]);
      panel.element.remove();
      const visible = spyOn(panel, "_visibleMessages").and.callThrough();

      await panel.update();

      expect(visible).not.toHaveBeenCalled();
    });

    // The whole point of the guard above: a panel that renders nothing until it
    // is seen has to render as soon as it is. Opened as a real pane item rather
    // than attached by hand, so this covers the path a user takes.
    it("renders as soon as it is opened in the workspace", async () => {
      jasmine.attachToDOM(lumine.views.getView(lumine.workspace));
      panel.element.remove();
      await publish(["error", "warning"]);
      expect(rowCount()).toBe(0);

      await panel.toggle();

      expect(panel._isOnScreen()).toBe(true);
      expect(rowCount()).toBe(2);

      await panel.toggle();
      expect(panel._isOnScreen()).toBe(false);
    });

    // A dock closes by shrinking a mask over content that keeps its own size,
    // so neither the element nor the ResizeObserver on it notices. Without a
    // subscription to the dock the panel would come back empty.
    it("follows the dock it lives in being closed and reopened", async () => {
      jasmine.attachToDOM(lumine.views.getView(lumine.workspace));
      panel.element.remove();
      await publish(["error"]);
      await panel.toggle();
      expect(rowCount()).toBe(1);

      const dock = lumine.workspace.paneContainerForItem(panel);
      dock.hide();
      await conditionPromise(() => rowCount() === 0);

      dock.show();
      await conditionPromise(() => rowCount() === 1);
    });

    // Runs on every cursor move as well, so it is the one that costs while
    // typing rather than the one that costs while linting.
    it("does not look for the cursor's row", async () => {
      const editor = await lumine.workspace.open();
      panel.setEditor(editor);
      await publish(["error"]);
      panel.element.remove();
      const sorted = spyOn(panel, "_getSortedMessages").and.callThrough();

      panel._updateCurrentRowHighlight();

      expect(sorted).not.toHaveBeenCalled();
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
      expect(row.querySelector(".diagnostics-file-path").textContent).toBe("untitled");
    });

    it("uses a named buffer in project rows and links to the same file", async () => {
      const file = path.resolve("project", "src", "main.js");
      editor.getBuffer().setPath(file);
      spyOn(lumine.project, "relativizePath").and.returnValue(["project", "src/main.js"]);
      await publishBufferMessage();
      messages[0].relatedInformation = [
        { message: "Origin", location: { file, position: messages[0].location.position } },
      ];
      front.render({ messages });
      await panel.update();
      expect(panel.element.querySelector(".diagnostics-file-path").title).toBe(file);
      expect(panel.element.querySelector(".diagnostics-related-location").textContent).toBe(
        "main.js:1:7",
      );
    });

    it("copies a buffer-only location using its current path when available", async () => {
      const copy = spyOn(lumine.clipboard, "write");
      await publishBufferMessage();
      const row = panel.element.querySelector(".diagnostics-row");
      for (const file of [undefined, path.resolve("saved.js")]) {
        if (file) editor.getBuffer().setPath(file);
        await lumine.commands.dispatch(row, "diagnostics:copy-details");
        const { location } = JSON.parse(copy.calls.mostRecent().args[0]);
        expect(location.file).toBe(file);
        expect(location.buffer).toBeUndefined();
        expect(messages[0].location.file).toBeUndefined();
      }
    });

    it("reveals it through the workspace in the editor's shared scroll zone", async () => {
      const open = spyOn(lumine.workspace, "open").and.callThrough();
      const requestedScroll = jasmine.createSpy("requested scroll");
      editor.onDidRequestAutoscroll(requestedScroll);
      lumine.config.set("editor.scrollZone", [25, 75]);
      await publishBufferMessage();

      await panel._openMessage(messages[0]);

      expect(open).toHaveBeenCalledWith(editor, { searchAllPanes: true });
      expect(editor.getCursorBufferPosition()).toEqual([0, 6]);
      expect(requestedScroll.calls.mostRecent().args[0].options.mode).toEqual([25, 75]);
    });

    it("uses the buffer index and abandons a split that closes during navigation", async () => {
      await publishBufferMessage();
      const copy = editor.copy();
      const pane = lumine.workspace
        .paneForItem(editor)
        .splitLeft({ items: [copy], activate: false });
      try {
        const position = editor.getCursorBufferPosition();
        const opening = Promise.withResolvers();
        const open = spyOn(lumine.workspace, "open").and.returnValue(opening.promise);
        const scan = spyOn(lumine.workspace, "getTextEditors").and.callThrough();
        const lookup = spyOn(lumine.workspace, "getTextEditorsForBuffer").and.callThrough();
        const move = spyOn(copy, "setCursorBufferPosition").and.callThrough();
        messages[0].location.file = "/old-name.js";
        const pending = panel._openMessage(messages[0]);
        expect(lookup).toHaveBeenCalledOnceWith(editor.getBuffer());
        expect(scan).not.toHaveBeenCalled();
        expect(open).toHaveBeenCalledOnceWith(copy, { searchAllPanes: true });
        copy.destroy();
        opening.resolve(copy);
        await pending;
        expect(move).not.toHaveBeenCalled();
        expect(editor.getCursorBufferPosition()).toEqual(position);
      } finally {
        if (!pane.isDestroyed()) pane.destroy();
      }
    });

    it("does nothing when no editor is showing the buffer any more", async () => {
      await publishBufferMessage();
      const orphan = { getPath: () => null };
      messages[0].location.buffer = orphan;
      const open = spyOn(lumine.workspace, "open").and.callThrough();

      panel.element.querySelector(".diagnostics-row").click();

      expect(open).not.toHaveBeenCalled();
    });
  });
});
