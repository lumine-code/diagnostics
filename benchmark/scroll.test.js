const { it } = require("node:test");
const assert = require("node:assert/strict");
const { Diagnostics } = require("../lib/diagnostics");
const { Front } = require("../lib/front");
const { normalize, fakeHub } = require("../spec/fake-hub");

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

// Renderer intervals include style and layout between callbacks. Keep the
// timing results informational and check coverage independently of hardware.
it(
  "reports wheel frames and visible rows in a large diagnostics panel",
  { timeout: 30000 },
  async () => {
    const stylesheet = lumine.themes.requireStylesheet(require.resolve("../styles/main.css"));
    const front = new Front();
    let messages = [];
    front.attach(fakeHub({ messages: () => messages, editor: () => null }));
    const panel = new Diagnostics(front);
    front.panel = panel;
    try {
      panel.element.style.cssText = "height:420px;width:920px";
      globalThis.attachToDOM(panel.element);
      await panel.update();
      messages = normalize(
        Array.from({ length: 10000 }, (_, row) => ({
          severity: "error",
          excerpt: "Argument of type `SomeThing" + row + "` is incompatible with `AnotherType`",
          location: {
            file: "/example.js",
            position: [
              [row, 0],
              [row, 1],
            ],
          },
        })),
      );
      front.render({ messages });
      await panel.update();
      const port = panel._scrollContainer();
      for (const step of [144, 480]) {
        port.scrollTop = 0;
        await panel.update();
        await frame();
        let previous = await frame();
        let maximumRows = 0;
        const intervals = [];
        for (let i = 0; i < 75; i++) {
          port.dispatchEvent(
            new WheelEvent("wheel", { deltaY: step, bubbles: true, cancelable: true }),
          );
          const now = await frame();
          intervals.push(now - previous);
          previous = now;
          const { start, end } = panel._window;
          maximumRows = Math.max(maximumRows, end - start);
          assert.ok(start * panel._rowHeight <= port.scrollTop + 1);
          assert.ok(end * panel._rowHeight >= port.scrollTop + port.clientHeight - 1);
        }
        assert.ok(port.scrollTop > 0);
        intervals.sort((a, b) => a - b);
        console.log(
          "DIAGNOSTICS_SCROLL=" +
            JSON.stringify({
              step,
              maximumRows,
              frames: intervals.length,
              p95: intervals[Math.ceil(intervals.length * 0.95) - 1],
              p99: intervals[Math.ceil(intervals.length * 0.99) - 1],
              over20ms: intervals.filter((ms) => ms > 20).length,
            }),
        );
        await new Promise((resolve) => setTimeout(resolve, 220));
      }
    } finally {
      await panel.destroy();
      front.dispose();
      stylesheet.dispose();
    }
  },
);
