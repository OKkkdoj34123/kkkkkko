import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CONFIG_ERROR_CODE,
  downloadOfficialConfig,
  isValidConfigVersion,
  readJsonDocument,
  resolvePublishedConfigVersion,
} from "../src/utils/officialTaskConfig.js";

const HOST = "https://cdn.example.com";
const MIRROR = "https://mirror.example.com";
const payload = { DailyTaskConf: { 1: { id: 1 } } };

/**
 * Build a fetch stub from a URL -> response map; unknown URLs return 404.
 * @param {Record<string, object|Error>} routes Per-URL response or thrown error.
 * @returns {{fetchImpl: Function, calls: string[]}} Stub and recorded call order.
 */
function routeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const route = routes[url];
    if (route instanceof Error) throw route;
    if (!route) return { ok: false, status: 404 };
    return route;
  };
  return { fetchImpl, calls };
}

const jsonOk = (value) => ({
  ok: true,
  status: 200,
  json: async () => value,
});

test("a server hash missing on the CDN is replaced by the published index version", async () => {
  const { fetchImpl, calls } = routeFetch({
    [`${HOST}/data/159b7a5224/config.json`]: undefined,
    [`${HOST}/data/version.json`]: jsonOk({ version: "da6870e190" }),
    [`${HOST}/data/da6870e190/config.json`]: jsonOk(payload),
  });
  const result = await downloadOfficialConfig({
    serverVersion: "159b7a5224",
    fetchImpl,
    hosts: [HOST],
    timeoutMs: 1000,
  });
  assert.equal(result.version, "da6870e190");
  assert.equal(result.source, "published-manifest");
  assert.deepEqual(result.config, payload);
  assert.deepEqual(calls, [
    `${HOST}/data/159b7a5224/config.json`,
    `${HOST}/data/version.json`,
    `${HOST}/data/da6870e190/config.json`,
  ]);
});

test("a deployed server hash is used directly without reading the index", async () => {
  const { fetchImpl, calls } = routeFetch({
    [`${HOST}/data/da6870e190/config.json`]: jsonOk(payload),
  });
  const result = await downloadOfficialConfig({
    serverVersion: "da6870e190",
    fetchImpl,
    hosts: [HOST],
  });
  assert.equal(result.source, "server");
  assert.equal(calls.length, 1);
});

test("an index that agrees with the server hash cannot loop forever", async () => {
  const { fetchImpl, calls } = routeFetch({
    [`${HOST}/data/version.json`]: jsonOk({ version: "deadbeef" }),
  });
  await assert.rejects(
    downloadOfficialConfig({
      serverVersion: "deadbeef",
      fetchImpl,
      hosts: [HOST, MIRROR],
      timeoutMs: 500,
    }),
    (error) => {
      assert.equal(error.code, CONFIG_ERROR_CODE.ALL_SOURCES_FAILED);
      return true;
    },
  );
  // One config attempt plus one index read per host; no repeated download loop.
  assert.equal(calls.length, 4);
});

test("a mirror host is used only for host-level failures", async () => {
  const serverError = new Error("boom");
  serverError.status = 503;
  const { fetchImpl, calls } = routeFetch({
    [`${HOST}/data/da6870e190/config.json`]: {
      ok: false,
      status: 503,
      json: async () => ({}),
    },
    [`${MIRROR}/data/da6870e190/config.json`]: jsonOk(payload),
  });
  const result = await downloadOfficialConfig({
    serverVersion: "da6870e190",
    fetchImpl,
    hosts: [HOST, MIRROR],
    timeoutMs: 500,
  });
  assert.equal(result.url, `${MIRROR}/data/da6870e190/config.json`);
  assert.ok(calls.includes(`${MIRROR}/data/da6870e190/config.json`));
});

test("timeouts are retried once before surfacing a timeout error", async () => {
  let attempt = 0;
  const fetchImpl = async () => {
    attempt++;
    if (attempt === 1) {
      const error = new Error("The operation was aborted due to timeout");
      error.name = "TimeoutError";
      throw error;
    }
    return jsonOk(payload);
  };
  const result = await downloadOfficialConfig({
    serverVersion: "da6870e190",
    fetchImpl,
    hosts: [HOST],
    timeoutMs: 500,
  });
  assert.deepEqual(result.config, payload);
  assert.equal(attempt, 2);
});

test("network failures report the aggregated source status", async () => {
  const networkError = new TypeError("Failed to fetch");
  const { fetchImpl } = routeFetch({
    [`${HOST}/data/da6870e190/config.json`]: networkError,
    [`${MIRROR}/data/da6870e190/config.json`]: networkError,
  });
  await assert.rejects(
    downloadOfficialConfig({
      serverVersion: "da6870e190",
      fetchImpl,
      hosts: [HOST, MIRROR],
      timeoutMs: 500,
    }),
    (error) => {
      assert.equal(error.code, CONFIG_ERROR_CODE.ALL_SOURCES_FAILED);
      assert.ok(error.message.includes(CONFIG_ERROR_CODE.NETWORK));
      return true;
    },
  );
});

test("an unusable server version is rejected before any network call", async () => {
  const { fetchImpl, calls } = routeFetch({});
  for (const version of ["", "../etc", null, 42, "a/b"]) {
    await assert.rejects(
      downloadOfficialConfig({ serverVersion: version, fetchImpl }),
      (error) => error.code === CONFIG_ERROR_CODE.BAD_VERSION,
    );
  }
  assert.equal(calls.length, 0);
  assert.equal(isValidConfigVersion("da6870e190"), true);
  assert.equal(isValidConfigVersion("a/b"), false);
});

test("an invalid index payload is reported as a bad version, not a crash", async () => {
  await assert.rejects(
    resolvePublishedConfigVersion(
      routeFetch({ [`${HOST}/data/version.json`]: jsonOk({ version: "../x" }) })
        .fetchImpl,
      HOST,
    ),
    (error) => error.code === CONFIG_ERROR_CODE.BAD_VERSION,
  );
});

test("a non-JSON body is classified separately from an HTTP failure", async () => {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError("Unexpected token < in JSON");
    },
  });
  await assert.rejects(
    readJsonDocument(fetchImpl, `${HOST}/x.json`),
    (error) => {
      assert.equal(error.code, CONFIG_ERROR_CODE.BAD_JSON);
      assert.equal(error.url, `${HOST}/x.json`);
      return true;
    },
  );
});

test("a response without a numeric status is not misreported as 404", async () => {
  const fetchImpl = async () => ({ ok: false });
  await assert.rejects(
    readJsonDocument(fetchImpl, `${HOST}/x.json`),
    (error) => {
      assert.equal(error.code, CONFIG_ERROR_CODE.HTTP_ERROR);
      assert.equal(error.status, undefined);
      return true;
    },
  );
});
