import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createTokenId,
  hashString,
  isSameAccount,
} from "../src/utils/tokenIdentity.js";

test("the same token always produces the same account id", () => {
  const token = "b3Blbj0xJnJvbGVJZD05OTk5Jm9hSUQ9YWJj";
  assert.equal(createTokenId(token), createTokenId(token));
  assert.equal(createTokenId(token), createTokenId(`${token} `));
});

test("different tokens produce different ids", () => {
  assert.notEqual(createTokenId("token-a"), createTokenId("token-b"));
});

test("ids are short and path safe", () => {
  const id = createTokenId("some-token-value");
  assert.match(id, /^token_[0-9a-z]+$/);
  assert.ok(id.length <= 20);
});

test("an empty token still yields an id so imports never crash", () => {
  assert.match(createTokenId(""), /^token_/);
});

test("accounts are matched by id, token or role+server", () => {
  const existing = {
    id: "token_1",
    token: "abc",
    roleId: 42,
    serverId: 7,
  };
  assert.equal(isSameAccount(existing, { id: "token_1" }), true);
  assert.equal(isSameAccount(existing, { id: "token_9", token: "abc" }), true);
  assert.equal(
    isSameAccount(existing, { id: "token_9", roleId: 42, serverId: 7 }),
    true,
  );
  assert.equal(
    isSameAccount(existing, { id: "token_9", token: "zzz", roleId: 1 }),
    false,
  );
});

test("hashString is deterministic and unsigned", () => {
  assert.equal(hashString("abc"), hashString("abc"));
  assert.ok(!hashString("abc").startsWith("-"));
});
