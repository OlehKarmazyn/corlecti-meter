import assert from "node:assert/strict";
import { test } from "node:test";
import { checkedTarget, openArgs } from "../../src/service/click.js";

// What a click may open: a terminal's own address of one of two shapes, a folder in an app, or an app.

const ITERM = "com.googlecode.iterm2";

test("an address of iTerm2 or Warp is opened as it is", () => {
  for (const url of [
    "iterm2:reveal?sessionid=w0t1p0:6F2A-11EE",
    "warp://session/0123456789abcdef",
    "warppreview://session/ABCDEF01",
  ]) {
    assert.deepEqual(openArgs({ bundleId: ITERM, url }), [url]);
    assert.deepEqual(checkedTarget({ bundleId: ITERM, url }), { bundleId: ITERM, url });
  }
});

test("any other address is dropped, and the app is what is left", () => {
  for (const url of [
    "https://example.test/",
    "file:///etc/passwd",
    "iterm2:/command?c=id",
    "iterm2:reveal?sessionid=w0t0p0:A&c=id",
    "iterm2:reveal?sessionid=",
    "warp://session/abc/../x",
    "warp://action/new_tab",
    " warp://session/ab",
  ]) {
    assert.deepEqual(checkedTarget({ bundleId: ITERM, url }), { bundleId: ITERM }, url);
  }
});

test("a folder is opened in its app; one that is no full path is dropped", () => {
  const bundleId = "com.microsoft.VSCode";
  assert.deepEqual(openArgs({ bundleId, folder: "/work/a b" }), ["-b", bundleId, "/work/a b"]);
  assert.deepEqual(checkedTarget({ bundleId, folder: "-a" }), { bundleId });
  assert.deepEqual(openArgs({ bundleId }), ["-b", bundleId]);
});

test("without the id of an app there is nothing to open", () => {
  for (const bundleId of ["", "-a", "a b", "../x"]) assert.equal(checkedTarget({ bundleId }), null);
});
