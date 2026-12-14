import { INodeExecutor, ExecutorResult } from "./registry";
import { IWorkflowNode } from "../../interfaces/WorkflowNode";
import { HttpRequestDeps, SafeRequest, safeFetch } from "../http/safe-request";

type AuthType = "none" | "bearer" | "basic" | "api_key";

const AUTHORIZATION_HEADER = "Authorization";

const parseBody = (body: string): unknown => {
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
};

export class HttpRequestExecutor implements INodeExecutor {
  constructor(private readonly deps: HttpRequestDeps = {}) {}

  async execute(_node: IWorkflowNode, inputs: Record<string, unknown>): Promise<ExecutorResult> {
    const url = (inputs.url as string) || "";
    if (!url) throw new Error("URL is required");

    const method = (inputs.method as string) || "GET";
    const headers = { ...((inputs.headers as Record<string, string>) || {}) };
    const body = inputs.body as string | undefined;
    const authType = (inputs.authType as AuthType) || "none";
    const sensitiveHeaders = [AUTHORIZATION_HEADER];

    switch (authType) {
      case "bearer": {
        const token = String(inputs.authToken ?? "").trim();
        if (token) headers[AUTHORIZATION_HEADER] = `Bearer ${token}`;
        break;
      }
      case "basic": {
        const username = String(inputs.authUsername ?? "").trim();
        const password = String(inputs.authPassword ?? "").trim();
        if (username || password) {
          headers[AUTHORIZATION_HEADER] = `Basic ${btoa(`${username}:${password}`)}`;
        }
        break;
      }
      case "api_key": {
        const apiKey = String(inputs.authApiKey ?? "").trim();
        const keyName = String(inputs.authKeyName ?? "X-API-Key").trim();
        const keyLocation = String(inputs.authKeyLocation ?? "header").trim();
        if (apiKey) {
          if (keyLocation === "query") {
            const separator = url.includes("?") ? "&" : "?";
            const fullUrl = `${url}${separator}${encodeURIComponent(keyName)}=${encodeURIComponent(apiKey)}`;
            return this.doRequest(method, fullUrl, headers, body, sensitiveHeaders);
          }
          headers[keyName] = apiKey;
          sensitiveHeaders.push(keyName);
        }
        break;
      }
    }

    return this.doRequest(method, url, headers, body, sensitiveHeaders);
  }

  private async doRequest(
    method: string,
    url: string,
    headers: Record<string, string>,
    body: string | undefined,
    sensitiveHeaders: string[]
  ): Promise<ExecutorResult> {
    const upperMethod = method.toUpperCase();
    const contentType = headers["Content-Type"] ?? headers["content-type"];

    if (body && upperMethod !== "GET" && !contentType) {
      headers["Content-Type"] = "application/json";
    }

    const request: SafeRequest = {
      url,
      method: upperMethod,
      headers,
      body: body && upperMethod !== "GET" ? body : undefined,
      sensitiveHeaders,
    };

    const response = await safeFetch(request, this.deps);

    return {
      outputs: {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        data: parseBody(response.body),
      },
    };
  }
}
