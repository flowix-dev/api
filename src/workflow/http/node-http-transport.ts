import http from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";

import type { HttpHop, HttpHopResponse } from "./safe-request";
import { authorityOf } from "./url-policy";

type ResponseHandler = (response: http.IncomingMessage) => void;

const createPinnedLookup = (address: string): LookupFunction => {
  const family = isIP(address);
  return (_hostname, options, callback) => {
    if (options.all) {
      callback(null, [{ address, family }]);
      return;
    }
    callback(null, address, family);
  };
};

const flattenHeaders = (headers: http.IncomingHttpHeaders): Record<string, string> => {
  const flattened: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    flattened[name] = Array.isArray(value) ? value.join(", ") : value;
  }
  return flattened;
};

const collectBody = (response: http.IncomingMessage, onDone: (body: string) => void): void => {
  let body = "";
  response.setEncoding("utf8");
  response.on("data", (chunk: string) => {
    body += chunk;
  });
  response.on("end", () => onDone(body));
};

const createRequest = (
  target: URL,
  hop: HttpHop,
  onResponse: ResponseHandler
): http.ClientRequest => {
  const lookup = createPinnedLookup(hop.address);
  const headers = { ...hop.headers, host: authorityOf(target) };

  if (target.protocol === "https:") {
    return https.request(
      target,
      { method: hop.method, headers, lookup, servername: hop.servername },
      onResponse
    );
  }

  return http.request(target, { method: hop.method, headers, lookup }, onResponse);
};

export const nodeHttpTransport = (hop: HttpHop): Promise<HttpHopResponse> =>
  new Promise((resolve, reject) => {
    const target = new URL(hop.url);
    const request = createRequest(target, hop, (response) => {
      collectBody(response, (body) => {
        resolve({
          status: response.statusCode ?? 0,
          statusText: response.statusMessage ?? "",
          headers: flattenHeaders(response.headers),
          body,
        });
      });
      response.on("error", reject);
    });

    request.on("error", reject);
    request.end(hop.body);
  });
