import test from "node:test";
import assert from "node:assert/strict";
import { parseMediaQuota } from "../server/config.ts";

test("upload quota defaults only when unset and supports disabling uploads", () => {
  assert.equal(parseMediaQuota(undefined), 50 * 1024 * 1024);
  assert.equal(parseMediaQuota("0"), 0);
  assert.equal(parseMediaQuota(" 2048 "), 2048);
  for (const value of ["", "-1", "1.2", "1MB", "Infinity", "9007199254740992"]) {
    assert.throws(() => parseMediaQuota(value), /MEDIA_QUOTA_BYTES/);
  }
});
