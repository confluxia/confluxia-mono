import { setTimeout } from "node:timers/promises";
import { hooks } from "hardhat";

const requestIntervalMs = 1_100;
const maxReadRetries = 3;
const readMethods = new Set([
  "eth_accounts",
  "eth_blockNumber",
  "eth_call",
  "eth_chainId",
  "eth_estimateGas",
  "eth_feeHistory",
  "eth_gasPrice",
  "eth_maxPriorityFeePerGas",
  "net_version",
]);
const transientCodes = new Set([
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET",
]);
const transientStatuses = new Set([408, 502, 503, 504]);

function retryAfterMs(header?: string): number | undefined {
  const seconds = Number(header);
  const delay = Number.isFinite(seconds) ? seconds * 1_000 : Date.parse(header ?? "") - Date.now();
  return Number.isFinite(delay) ? Math.max(requestIntervalMs, delay) : undefined;
}

function retryDelayMs(error: unknown, attempt: number): number | undefined {
  const backoffMs = 2_000 * 2 ** attempt;
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const { code, statusCode, headers } = cause as Error & {
      code?: string;
      statusCode?: number;
      headers?: Record<string, string>;
    };
    if (statusCode === 429) {
      return retryAfterMs(headers?.["retry-after"]) ?? 60_000;
    }
    if (statusCode !== undefined && transientStatuses.has(statusCode)) {
      return retryAfterMs(headers?.["retry-after"]) ?? backoffMs;
    }
    if (code !== undefined && transientCodes.has(code)) return backoffMs;
  }
}

export function paceBittensorRpc(networkName: string) {
  let queue = Promise.resolve();
  let nextRequestAt = 0;

  function waitForRequestSlot() {
    const slot = queue.then(async () => {
      while (performance.now() < nextRequestAt) {
        await setTimeout(nextRequestAt - performance.now());
      }
      nextRequestAt = performance.now() + requestIntervalMs;
    });
    queue = slot;
    return slot;
  }

  hooks.registerHandlers("network", {
    async onRequest(context, connection, request, next) {
      if (connection.networkName !== networkName || connection.networkConfig.type !== "http") {
        return next(context, connection, request);
      }

      const isRead = request.method.startsWith("eth_get") || readMethods.has(request.method);
      for (let attempt = 0; ; attempt++) {
        // Hardhat can make nested RPC calls to validate the chain ID or prepare a transaction.
        // Release the request slot before invoking those handlers.
        await waitForRequestSlot();
        try {
          return await next(context, connection, request);
        } catch (error) {
          const delay = retryDelayMs(error, attempt);
          if (delay === undefined) throw error;
          nextRequestAt = Math.max(nextRequestAt, performance.now() + delay);
          if (!isRead || attempt >= maxReadRetries) throw error;
          console.warn(
            `Bittensor RPC request interrupted. Retrying ${request.method} in ${Math.ceil(delay / 1_000)}s ` +
            `(${attempt + 1}/${maxReadRetries}).`,
          );
        }
      }
    },
  });
}
