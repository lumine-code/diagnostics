function hide(element, hidden) {
  if (element.hidden !== hidden) element.hidden = hidden;
}

class StatusPanel {
  constructor(pkg, statusBar = null) {
    this.pkg = pkg;
    this.statusBar = statusBar;
    this.statusTile = null;
    this.editor = pkg.editor;
    this.statusMode = true;
    this.counters = [];
    this.messageCount = 0;
    this.lintingDisabled = false;
    this.destroyed = false;

    this.element = document.createElement("status-bar-tile");
    this.element.className = "diagnostics-status";
    this.element.setAttribute("data-context-menu-boundary", "");
    this.projectIcon = document.createElement("span");
    this.projectIcon.className = "diagnostics-status-project icon icon-file-directory";
    this.projectIcon.setAttribute("aria-hidden", "true");
    this.element.appendChild(this.projectIcon);
    this.stateIcon = document.createElement("span");
    this.stateIcon.className = "diagnostics-status-state icon icon-checklist";
    this.stateIcon.setAttribute("aria-hidden", "true");
    this.element.appendChild(this.stateIcon);
    this.omittedLabel = document.createElement("span");
    this.omittedLabel.className = "diagnostics-status-omitted";
    this.element.appendChild(this.omittedLabel);

    this.element.onmousedown = (e) => {
      if (e.button === 1) e.preventDefault();
    };
    this.element.onclick = this.element.onauxclick = (e) => this.onClick(e);

    // observe supplies the initial value synchronously, before the tile mounts.
    this.configDisposable = lumine.config.observe("diagnostics.statusMode", (value) => {
      this.statusMode = value;
      this.update();
    });

    this.tooltipDisposable = lumine.tooltips.add(this.element, {
      html: false,
      keyBindingCommand: "diagnostics:toggle-focus",
      keyBindingTarget: lumine.workspace.getElement(),
      title: () => this.getTooltipTitle(),
    });

    this.addToStatusBar();
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.element.onmousedown = this.element.onclick = this.element.onauxclick = null;
    this.removeFromStatusBar();
    this.configDisposable.dispose();
    this.tooltipDisposable.dispose();
    this.element.remove();
  }

  setEditor(editor) {
    if (this.destroyed) return;
    // Front updates the panel and status together after switching the editor.
    this.editor = editor;
  }

  addToStatusBar() {
    if (!this.statusBar || this.statusTile) return;
    this.statusTile = this.statusBar.addLeftTile({ item: this, priority: 210 });
  }

  removeFromStatusBar() {
    const tile = this.statusTile;
    this.statusTile = null;
    tile?.destroy();
  }

  getTooltipTitle() {
    const action = "Click to toggle the panel.";
    if (!this.pkg.hub) return `Diagnostics unavailable. ${action}`;
    const scope = this.pkg.viewMode === "project" ? "Project" : "File";
    const state = this.lintingDisabled
      ? "linting disabled for this file"
      : this.messageCount === 0
        ? this.omittedCount
          ? "no messages shown"
          : "no messages"
        : `${this.messageCount} ${this.messageCount === 1 ? "message" : "messages"}`;
    const omitted = this.omittedCount ? ` ${this.omittedCount.toLocaleString()} omitted.` : "";
    return `${scope} diagnostics: ${state}.${omitted} ${action}`;
  }

  /**
   * One counter per severity, built from the hub's vocabulary when available,
   * or from Front's baseline before the hub connects. The tile stays attached
   * even before the first editor, so the status bar has a stable control from
   * the first paint.
   */
  buildCounters() {
    const records = this.pkg.severities.records;
    if (this.counterRecords === records) {
      return;
    }
    this.counterRecords = records;
    for (const { counter } of this.counters) {
      counter.remove();
    }
    this.counters = records.map((severity) => {
      const counter = document.createElement("span");
      counter.className = "diagnostics-status-counter";
      const icon = document.createElement("span");
      icon.className = `icon ${severity.icon}`;
      icon.setAttribute("aria-hidden", "true");
      counter.appendChild(icon);
      const label = document.createElement("span");
      counter.appendChild(label);
      this.element.insertBefore(counter, this.omittedLabel);
      return { severity, counter, label };
    });
  }

  update() {
    this.buildCounters();
    const counts = this.pkg.getMessageCounts();
    // Disabling one file does not disable the rest of the project's diagnostics.
    const lintingDisabled = this.pkg.viewMode !== "project" && this.pkg.isLintingDisabled();
    this.lintingDisabled = lintingDisabled;

    let messageCount = 0;
    for (const { severity, counter, label } of this.counters) {
      const count = counts[severity.name] ?? 0;
      counter.classList.toggle(severity.textClass, count > 0 && Boolean(this.pkg.hub));
      if (label.textContent !== String(count)) label.textContent = count;
      counter.classList.toggle("diagnostics-status-counter-hidden", count === 0);
      messageCount += count;
    }
    this.messageCount = messageCount;
    const omittedCount = (this.omittedCount = this.pkg.getOmittedCount());
    hide(this.omittedLabel, omittedCount === 0);
    const omitted = omittedCount ? `${omittedCount.toLocaleString()} omitted` : "";
    if (this.omittedLabel.textContent !== omitted) this.omittedLabel.textContent = omitted;

    // An empty result does not prove that a provider has checked the file.
    this.stateIcon.classList.toggle("icon-checklist", !lintingDisabled);
    this.stateIcon.classList.toggle("icon-circle-slash", lintingDisabled);
    hide(this.stateIcon, (messageCount > 0 || omittedCount > 0) && !lintingDisabled);
    hide(this.projectIcon, this.pkg.viewMode !== "project");

    this.element.classList.toggle("linting-disabled", lintingDisabled);
    this.element.classList.toggle("diagnostics-status-unavailable", !this.pkg.hub);
    this.element.classList.toggle("project-mode", this.pkg.viewMode === "project");
    this.element.classList.toggle(
      "diagnostics-status-hidden",
      !this.statusMode && messageCount === 0 && omittedCount === 0 && !lintingDisabled,
    );
    const title = this.getTooltipTitle();
    if (this.element.getAttribute("aria-label") !== title)
      this.element.setAttribute("aria-label", title);
  }

  // Gestures and menus share this package's commands. Their handlers reach the
  // connected diagnostics backend through its service handle.
  dispatch(command) {
    return lumine.commands.dispatch(this.element, command);
  }

  onClick(e) {
    if (this.destroyed) return;
    if (e.button === 0) {
      if (process.platform === "darwin" && e.ctrlKey) return;
      if (e.metaKey || e.ctrlKey) this.dispatch("diagnostics:next");
      else if (e.shiftKey) this.dispatch("diagnostics:previous");
      else this.dispatch("diagnostics:toggle");
    } else if (e.button === 1) {
      e.preventDefault();
      this.dispatch(
        this.pkg.viewMode === "project" ? "diagnostics:file-mode" : "diagnostics:project-mode",
      );
    }
  }
}

module.exports = { StatusPanel };
