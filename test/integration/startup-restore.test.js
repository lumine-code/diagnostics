const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("diagnostics startup restoration", () => {
  let pack;

  beforeEach(async () => {
    if (lumine.packages.getLoadedPackage("diagnostics"))
      await lumine.packages.unloadPackage("diagnostics", { serialize: false });
    pack = lumine.packages.loadPackage("diagnostics");
    pack.initializeForExternalUse("startup restoration spec");
  });

  afterEach(async () => {
    if (lumine.packages.getLoadedPackage("diagnostics"))
      await lumine.packages.unloadPackage("diagnostics", { serialize: false });
  });

  it("destroys a restored panel when startup stops before activation", async (t) => {
    const panel = pack.mainModule.deserializePanel();
    t.mock.method(panel, "destroy");
    await pack.deactivate();
    assert.equal(panel.destroy.mock.callCount(), 1);
  });

  it("keeps the restored panel when activation follows", async () => {
    const panel = pack.mainModule.deserializePanel();
    await lumine.packages.activatePackage("diagnostics");
    assert.equal(pack.mainModule.deserializePanel(), panel);
    await pack.deactivate();
  });
});
