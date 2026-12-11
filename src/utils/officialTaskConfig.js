/**
 * Official data-config transport.
 *
 * The client asks the game server for the current data-bundle version
 * (`system_getdatabundlever`) and downloads the matching table bundle from the
 * resource CDN. That hash is NOT guaranteed to be a directory that exists on the
 * CDN: the CDN publishes its own index at `data/version.json`. When the server
 * hash returns 404 we must resolve the published version from that index instead
 * of failing the whole task run.
 *
 * This module owns only transport and version resolution. Table validation stays
 * in `dailyTaskState.js` so a bad payload can never be mistaken for valid data.
 */

export const OFFICIAL_CONFIG_CDN_HOSTS = [
  "https://xxz-xyzw-res.hortorgames.com",
  "https://xxz-xyzw-alires.hortorgames.com",
];

export const CONFIG_VERSION_PATTERN = /^[\w-]+$/;

/** Full table bundle is ~15 MB; slow mobile links need a generous ceiling. */
export const DEFAULT_CONFIG_DOWNLOAD_TIMEOUT_MS = 120_000;

const MANIFEST_TIMEOUT_MS = 15_000;
const RETRYABLE_STATUS = 500;
const RETRY_DELAY_MS = 800;

/** Error codes surfaced to callers and logs. */
export const CONFIG_ERROR_CODE = {
  UNSUPPORTED: "UNSUPPORTED",
  BAD_VERSION: "BAD_VERSION",
  NOT_FOUND: "NOT_FOUND",
  HTTP_ERROR: "HTTP_ERROR",
  BAD_JSON: "BAD_JSON",
  TIMEOUT: "TIMEOUT",
  NETWORK: "NETWORK",
  UNKNOWN: "UNKNOWN",
  ALL_SOURCES_FAILED: "ALL_SOURCES_FAILED",
};

export class OfficialConfigError extends Error {
  /**
   * @param {string} message Human readable reason.
   * @param {object} [details] Machine readable classification.
   * @param {string} [details.code] One of CONFIG_ERROR_CODE.
   * @param {string} [details.url] Address that failed.
   * @param {number} [details.status] HTTP status when available.
   * @param {string} [details.version] Config version attempted.
   * @param {Error} [details.cause] Underlying error.
   * @param {Array<OfficialConfigError>} [details.attempts] Per-source failures.
   */
  constructor(message, details = {}) {
    super(message);
    this.name = "OfficialConfigError";
    this.code = details.code || CONFIG_ERROR_CODE.UNKNOWN;
    this.url = details.url;
    this.status = details.status;
    this.version = details.version;
    if (details.cause) this.cause = details.cause;
    if (details.attempts) this.attempts = details.attempts;
  }
}

/**
 * @param {unknown} value Candidate config version.
 * @returns {boolean} Whether the value can be used as a CDN path segment.
 */
export function isValidConfigVersion(value) {
  return typeof value === "string" && CONFIG_VERSION_PATTERN.test(value);
}

/** A host-level failure is worth retrying on the mirror; a 404 or bad hash is not. */
const hostLevelCodes = new Set([
  CONFIG_ERROR_CODE.NETWORK,
  CONFIG_ERROR_CODE.TIMEOUT,
  CONFIG_ERROR_CODE.BAD_JSON,
]);

function isHostLevelFailure(error) {
  if (!error) return false;
  if (hostLevelCodes.has(error.code)) return true;
  return (
    error.code === CONFIG_ERROR_CODE.HTTP_ERROR &&
    Number.isFinite(error.status) &&
    error.status >= RETRYABLE_STATUS
  );
}

/** AbortSignal.timeout is missing in older WebViews; fall back to a controller. */
function withTimeoutSignal(timeoutMs) {
  if (!(typeof timeoutMs === "number" && timeoutMs > 0))
    return { signal: undefined, dispose() {} };
  if (
    typeof AbortSignal !== "undefined" &&
    typeof AbortSignal.timeout === "function"
  ) {
    try {
      return { signal: AbortSignal.timeout(timeoutMs), dispose() {} };
    } catch {
      // Fall through to the controller implementation.
    }
  }
  if (typeof AbortController === "undefined")
    return { signal: undefined, dispose() {} };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return { signal: controller.signal, dispose: () => clearTimeout(timer) };
}

function classifyThrown(error, url, timeoutMs) {
  if (error instanceof OfficialConfigError) return error;
  const name = error?.name;
  if (name === "TimeoutError" || name === "AbortError")
    return new OfficialConfigError(`请求超时（>${timeoutMs}ms）`, {
      code: CONFIG_ERROR_CODE.TIMEOUT,
      url,
      cause: error,
    });
  // Only real fetch failures (TypeError) are retryable network errors. Anything
  // else is a programming/abort error and must surface unchanged.
  if (name === "TypeError")
    return new OfficialConfigError(`网络请求失败：${error.message}`, {
      code: CONFIG_ERROR_CODE.NETWORK,
      url,
      cause: error,
    });
  return new OfficialConfigError(error?.message || "未知错误", {
    code: CONFIG_ERROR_CODE.UNKNOWN,
    url,
    cause: error,
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fetch and parse one JSON document.
 * Retries only transient 5xx and timeout failures.
 * @param {Function} fetchImpl Fetch-compatible implementation.
 * @param {string} url Absolute address.
 * @param {object} [options] Timeout, retry budget and diagnostics hook.
 * @returns {Promise<unknown>} Parsed JSON payload.
 */
export async function readJsonDocument(fetchImpl, url, options = {}) {
  const {
    timeoutMs = DEFAULT_CONFIG_DOWNLOAD_TIMEOUT_MS,
    attempts = 1,
    onDiagnostic = () => {},
  } = options;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const { signal, dispose } = withTimeoutSignal(timeoutMs);
    try {
      const response = await fetchImpl(url, signal ? { signal } : {});
      if (!response || !response.ok) {
        const status = Number(response?.status);
        throw new OfficialConfigError(
          Number.isFinite(status) ? `HTTP ${status}` : "响应状态未知",
          {
            code:
              status === 404
                ? CONFIG_ERROR_CODE.NOT_FOUND
                : CONFIG_ERROR_CODE.HTTP_ERROR,
            url,
            status: Number.isFinite(status) ? status : undefined,
          },
        );
      }
      try {
        return await response.json();
      } catch (cause) {
        throw new OfficialConfigError("响应不是合法 JSON", {
          code: CONFIG_ERROR_CODE.BAD_JSON,
          url,
          cause,
        });
      }
    } catch (error) {
      const normalized = classifyThrown(error, url, timeoutMs);
      const retryable =
        isHostLevelFailure(normalized) &&
        normalized.code !== CONFIG_ERROR_CODE.BAD_JSON;
      if (!retryable || attempt === attempts) throw normalized;
      onDiagnostic({ type: "retry", url, attempt, error: normalized });
      await sleep(RETRY_DELAY_MS * attempt);
    } finally {
      dispose();
    }
  }

  throw new OfficialConfigError("配置下载失败", {
    code: CONFIG_ERROR_CODE.UNKNOWN,
    url,
  });
}

/**
 * Read the CDN-published config index (`data/version.json`).
 * @param {Function} fetchImpl Fetch-compatible implementation.
 * @param {string} host Resource host.
 * @param {object} [options] Timeout and diagnostics hook.
 * @returns {Promise<{version: string, url: string}>} Published directory version.
 */
export async function resolvePublishedConfigVersion(
  fetchImpl,
  host,
  options = {},
) {
  const { timeoutMs = MANIFEST_TIMEOUT_MS, onDiagnostic } = options;
  const url = `${host}/data/version.json`;
  const payload = await readJsonDocument(fetchImpl, url, {
    timeoutMs,
    onDiagnostic,
  });
  const version =
    typeof payload === "string" ? payload : payload && payload.version;
  if (!isValidConfigVersion(version))
    throw new OfficialConfigError("版本清单内容无效", {
      code: CONFIG_ERROR_CODE.BAD_VERSION,
      url,
    });
  return { version, url };
}

/**
 * Download the table bundle, resolving the published directory when the server
 * hash is not deployed on the CDN.
 * @param {object} options Lookup inputs.
 * @param {string} options.serverVersion Hash returned by system_getdatabundlever.
 * @param {Function} [options.fetchImpl] Fetch-compatible implementation.
 * @param {string[]} [options.hosts] Resource hosts tried in order.
 * @param {number} [options.timeoutMs] Per-request timeout.
 * @param {Function} [options.onDiagnostic] Receives retry/fallback events.
 * @returns {Promise<{config: object, version: string, url: string, source: string}>} Bundle and provenance.
 * @throws {OfficialConfigError} When no source returns a readable bundle.
 */
export async function downloadOfficialConfig({
  serverVersion,
  fetchImpl = globalThis.fetch,
  hosts = OFFICIAL_CONFIG_CDN_HOSTS,
  timeoutMs = DEFAULT_CONFIG_DOWNLOAD_TIMEOUT_MS,
  onDiagnostic = () => {},
} = {}) {
  if (typeof fetchImpl !== "function")
    throw new OfficialConfigError("当前环境不支持网络请求", {
      code: CONFIG_ERROR_CODE.UNSUPPORTED,
    });
  if (!isValidConfigVersion(serverVersion))
    throw new OfficialConfigError("服务器版本号无效", {
      code: CONFIG_ERROR_CODE.BAD_VERSION,
      version: serverVersion,
    });

  const failures = [];
  for (const host of hosts) {
    if (!host) continue;
    const serverUrl = `${host}/data/${serverVersion}/config.json`;
    try {
      const config = await readJsonDocument(fetchImpl, serverUrl, {
        timeoutMs,
        attempts: 2,
        onDiagnostic,
      });
      return {
        config,
        version: serverVersion,
        url: serverUrl,
        source: "server",
      };
    } catch (error) {
      failures.push(error);
      if (error.code !== CONFIG_ERROR_CODE.NOT_FOUND) {
        onDiagnostic({ type: "source-failed", url: serverUrl, error });
        if (!isHostLevelFailure(error)) break;
        continue;
      }
      // The server hash is not deployed here: ask the CDN which version it serves.
      try {
        const published = await resolvePublishedConfigVersion(fetchImpl, host, {
          timeoutMs: Math.min(timeoutMs, MANIFEST_TIMEOUT_MS),
          onDiagnostic,
        });
        if (published.version === serverVersion) {
          failures.push(
            new OfficialConfigError("版本清单与服务器版本一致但配置缺失", {
              code: CONFIG_ERROR_CODE.NOT_FOUND,
              url: published.url,
              version: published.version,
            }),
          );
          continue;
        }
        const publishedUrl = `${host}/data/${published.version}/config.json`;
        const config = await readJsonDocument(fetchImpl, publishedUrl, {
          timeoutMs,
          onDiagnostic,
        });
        onDiagnostic({
          type: "version-fallback",
          from: serverVersion,
          to: published.version,
        });
        return {
          config,
          version: published.version,
          url: publishedUrl,
          source: "published-manifest",
        };
      } catch (fallbackError) {
        failures.push(fallbackError);
      }
    }
  }

  // A single definitive failure is reported as-is so the original reason survives.
  if (failures.length === 1) throw failures[0];

  const detail =
    failures
      .map((error) => {
        const status = error.status ? ` ${error.status}` : "";
        return `${error.code}${status}`;
      })
      .join("；") || "无可用配置地址";
  throw new OfficialConfigError(`官方配置来源全部失败：${detail}`, {
    code: CONFIG_ERROR_CODE.ALL_SOURCES_FAILED,
    attempts: failures,
  });
}

/**
 * Compact human readable failure detail for logs.
 * @param {Error} error Failure raised by this module or the caller.
 * @returns {string} Detail without a stack trace.
 */
export function describeConfigError(error) {
  if (!error) return "未知错误";
  if (!(error instanceof OfficialConfigError))
    return error.message || String(error);
  const parts = [error.message];
  if (error.version) parts.push(`版本 ${error.version}`);
  if (error.url) parts.push(error.url);
  return parts.join("，");
}
