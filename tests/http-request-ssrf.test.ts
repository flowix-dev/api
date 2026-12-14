import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { HttpRequestExecutor } from "../src/workflow/executors/http-request.executor";
import { nodeHttpTransport } from "../src/workflow/http/node-http-transport";
import type { HttpHop, HttpHopResponse } from "../src/workflow/http/safe-request";
import {
  ADDRESS_MESSAGE,
  HOST_MESSAGE,
  INVALID_URL_MESSAGE,
  PORT_MESSAGE,
  REDIRECTS_MESSAGE,
  RESOLUTION_MESSAGE,
  SCHEME_MESSAGE,
  assertAllowedUrl,
  authorityOf,
  classifyAddress,
} from "../src/workflow/http/url-policy";

const PUBLIC_ADDRESS = "93.184.216.34";

interface Counters {
  resolves: number;
  transports: number;
}

type Responder = HttpHopResponse | ((hop: HttpHop) => HttpHopResponse);

interface Harness {
  counters: Counters;
  hops: HttpHop[];
  respond: (responder: Responder) => void;
  run: (inputs: Record<string, unknown>) => Promise<{ outputs: Record<string, unknown> }>;
}

function okResponse(overrides: Partial<HttpHopResponse> = {}): HttpHopResponse {
  return {
    status: 200,
    statusText: "OK",
    headers: { "content-type": "application/json" },
    body: '{"ok":true}',
    ...overrides,
  };
}

function createHarness(
  answers: string[] | ((hostname: string, call: number) => string[]) = [PUBLIC_ADDRESS]
): Harness {
  const hops: HttpHop[] = [];
  const counters: Counters = { resolves: 0, transports: 0 };
  let responder: Responder = okResponse();

  const executor = new HttpRequestExecutor({
    resolve: async (hostname) => {
      counters.resolves += 1;
      return typeof answers === "function" ? answers(hostname, counters.resolves) : answers;
    },
    transport: async (hop) => {
      counters.transports += 1;
      hops.push(hop);
      return typeof responder === "function" ? responder(hop) : responder;
    },
  });

  return {
    counters,
    hops,
    respond: (next) => {
      responder = next;
    },
    run: (inputs) => executor.execute({} as never, inputs),
  };
}

function readSource(relativePath: string): string {
  return readFileSync(join(process.cwd(), relativePath), "utf8");
}

function redirectTo(location: string, status = 302): HttpHopResponse {
  return { status, statusText: "Redirect", headers: { location }, body: "" };
}

interface PayloadRow {
  url: string;
  message: string;
  resolverUsed: boolean;
}

const payloadTable: PayloadRow[] = [
  { url: "http://2130706433/", message: ADDRESS_MESSAGE, resolverUsed: false },
  { url: "http://0x7f000001/", message: ADDRESS_MESSAGE, resolverUsed: false },
  { url: "http://0177.0.0.1/", message: ADDRESS_MESSAGE, resolverUsed: false },
  { url: "http://127.0.0.1/", message: ADDRESS_MESSAGE, resolverUsed: false },
  { url: "http://[::1]/", message: ADDRESS_MESSAGE, resolverUsed: false },
  { url: "http://[::ffff:127.0.0.1]/", message: ADDRESS_MESSAGE, resolverUsed: false },
  { url: "http://[::ffff:169.254.169.254]/", message: ADDRESS_MESSAGE, resolverUsed: false },
  {
    url: "http://169.254.169.254/latest/meta-data/",
    message: ADDRESS_MESSAGE,
    resolverUsed: false,
  },
  { url: "http://10.0.0.1/", message: ADDRESS_MESSAGE, resolverUsed: false },
  { url: "http://172.16.0.1/", message: ADDRESS_MESSAGE, resolverUsed: false },
  { url: "http://192.168.1.1/", message: ADDRESS_MESSAGE, resolverUsed: false },
  { url: "http://100.64.0.1/", message: ADDRESS_MESSAGE, resolverUsed: false },
  { url: "http://0.0.0.0/", message: ADDRESS_MESSAGE, resolverUsed: false },
  { url: "http://localhost/", message: HOST_MESSAGE, resolverUsed: false },
  { url: "http://LOCALHOST./", message: HOST_MESSAGE, resolverUsed: false },
  { url: "http://metadata.google.internal./", message: HOST_MESSAGE, resolverUsed: false },
  { url: "http://printer.local/", message: HOST_MESSAGE, resolverUsed: false },
  { url: "http://127.0.0.1.nip.io/", message: ADDRESS_MESSAGE, resolverUsed: true },
  { url: "http://localtest.me/", message: ADDRESS_MESSAGE, resolverUsed: true },
  { url: "https://example.com:8443/", message: PORT_MESSAGE, resolverUsed: false },
  { url: "http://example.com:22/", message: PORT_MESSAGE, resolverUsed: false },
  { url: "ftp://example.com/", message: SCHEME_MESSAGE, resolverUsed: false },
  { url: "file:///etc/passwd", message: SCHEME_MESSAGE, resolverUsed: false },
  { url: "not a url", message: INVALID_URL_MESSAGE, resolverUsed: false },
];

test("assertAllowedUrl rejects the payload table without any I/O", () => {
  for (const row of payloadTable) {
    if (row.resolverUsed) {
      assert.equal(assertAllowedUrl(row.url).address, undefined);
      continue;
    }
    assert.throws(
      () => assertAllowedUrl(row.url),
      { message: row.message },
      `${row.url} must be rejected by assertAllowedUrl`
    );
  }

  const allowed = assertAllowedUrl("https://api.example.com/health");
  assert.equal(allowed.hostname, "api.example.com");
  assert.equal(allowed.address, undefined);
  assert.equal(assertAllowedUrl("https://Example.COM./x").hostname, "example.com");
  assert.equal(assertAllowedUrl("http://example.com/").hostname, "example.com");
  assert.equal(assertAllowedUrl("https://example.com:443/").hostname, "example.com");
  assert.equal(assertAllowedUrl("https://93.184.216.34/").address, "93.184.216.34");
  assert.equal(assertAllowedUrl("https://[2606:4700::1111]/").hostname, "2606:4700::1111");
});

test("the executor rejects the payload table before opening a socket", async () => {
  for (const row of payloadTable) {
    const harness = createHarness(row.resolverUsed ? ["127.0.0.1"] : [PUBLIC_ADDRESS]);

    await assert.rejects(
      () => harness.run({ url: row.url }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, row.message, `${row.url} rejected with "${error.message}"`);
        return true;
      }
    );

    assert.equal(harness.counters.transports, 0, `${row.url} must not reach the transport`);
    assert.equal(harness.counters.resolves, row.resolverUsed ? 1 : 0, `${row.url} resolver usage`);
  }
});

test("classifyAddress blocks every reserved range and keeps public space", () => {
  const blocked = [
    "0.0.0.1",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.8",
    "192.0.2.10",
    "192.168.0.1",
    "198.18.0.1",
    "198.51.100.10",
    "203.0.113.10",
    "224.0.0.1",
    "240.0.0.1",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "64:ff9b::1",
    "100::1",
    "2001:db8::1",
    "fc00::1",
    "fe80::1",
    "ff02::1",
  ];
  const publicly = ["93.184.216.34", "8.8.8.8", "2001:4860:4860::8888", "2606:4700::1111"];

  for (const address of blocked) {
    assert.equal(classifyAddress(address), "blocked", `${address} must be blocked`);
  }
  for (const address of publicly) {
    assert.equal(classifyAddress(address), "public", `${address} must be public`);
  }
  assert.equal(classifyAddress("not-an-address"), "blocked");
});

test("resolved answers and the connected address are the same decision", async () => {
  const privateAnswer = createHarness(["127.0.0.1"]);
  await assert.rejects(() => privateAnswer.run({ url: "http://internal.example/" }), {
    message: ADDRESS_MESSAGE,
  });
  assert.equal(privateAnswer.counters.transports, 0);

  const mixedAnswers = createHarness([PUBLIC_ADDRESS, "10.0.0.7"]);
  await assert.rejects(() => mixedAnswers.run({ url: "http://mixed.example/" }), {
    message: ADDRESS_MESSAGE,
  });
  assert.equal(mixedAnswers.counters.transports, 0);

  const emptyAnswers = createHarness([]);
  await assert.rejects(() => emptyAnswers.run({ url: "http://empty.example/" }), {
    message: RESOLUTION_MESSAGE,
  });
  assert.equal(emptyAnswers.counters.transports, 0);

  const failingResolver = new HttpRequestExecutor({
    resolve: async () => {
      throw new Error("ENOTFOUND");
    },
    transport: async () => {
      throw new Error("transport must not be called");
    },
  });
  await assert.rejects(
    () => failingResolver.execute({} as never, { url: "http://missing.example/" }),
    {
      message: RESOLUTION_MESSAGE,
    }
  );
});

test("a rebinding resolver cannot reach the private address", async () => {
  let calls = 0;
  const hops: HttpHop[] = [];
  const executor = new HttpRequestExecutor({
    resolve: async () => {
      calls += 1;
      return calls === 1 ? [PUBLIC_ADDRESS] : ["127.0.0.1"];
    },
    transport: async (hop) => {
      hops.push(hop);
      return okResponse();
    },
  });

  const result = await executor.execute({} as never, { url: "http://rebind.example/" });

  assert.equal(result.outputs.status, 200);
  assert.equal(calls, 1);
  assert.equal(hops.length, 1);
  assert.equal(hops[0].address, PUBLIC_ADDRESS);
});

test("redirects are revalidated per hop and cannot reach metadata", async () => {
  const harness = createHarness();
  harness.respond(redirectTo("http://169.254.169.254/latest/meta-data/"));

  await assert.rejects(() => harness.run({ url: "https://public.example/" }), {
    message: ADDRESS_MESSAGE,
  });

  assert.equal(harness.counters.transports, 1);
  assert.equal(harness.hops.length, 1);
  assert.equal(harness.hops[0].address, PUBLIC_ADDRESS);
});

test("redirects stop after five hops", async () => {
  const harness = createHarness();
  harness.respond(redirectTo("https://loop.example/next"));

  await assert.rejects(() => harness.run({ url: "https://loop.example/" }), {
    message: REDIRECTS_MESSAGE,
  });

  assert.equal(harness.counters.transports, 6);
});

test("a POST redirect chain stops after five hops", async () => {
  const harness = createHarness();
  harness.respond(redirectTo("https://loop.example/next", 307));

  await assert.rejects(
    () => harness.run({ url: "https://loop.example/", method: "POST", body: '{"a":1}' }),
    { message: REDIRECTS_MESSAGE }
  );

  assert.equal(harness.counters.transports, 6);
  assert.equal(harness.hops[5].method, "POST");
  assert.equal(harness.hops[5].body, '{"a":1}');
});

test("a relative Location is resolved against the current hop", async () => {
  const harness = createHarness();
  harness.respond((hop) =>
    hop.url === "https://a.example/start" ? redirectTo("/next?page=2") : okResponse()
  );

  await harness.run({ url: "https://a.example/start" });

  assert.equal(harness.hops[1].url, "https://a.example/next?page=2");
  assert.equal(harness.hops[1].address, PUBLIC_ADDRESS);
});

test("303 switches any method to GET without a body", async () => {
  const harness = createHarness();
  harness.respond((hop) =>
    hop.url === "https://origin.example/" ? redirectTo("https://see.example/", 303) : okResponse()
  );

  await harness.run({ url: "https://origin.example/", method: "PUT", body: '{"a":1}' });

  assert.equal(harness.hops[1].method, "GET");
  assert.equal(harness.hops[1].body, undefined);
});

test("a response without a redirect status is returned as a normal response", async () => {
  const harness = createHarness();
  harness.respond({
    status: 304,
    statusText: "Not Modified",
    headers: { location: "http://169.254.169.254/" },
    body: "",
  });

  const result = await harness.run({ url: "https://api.example.com/" });

  assert.equal(result.outputs.status, 304);
  assert.equal(harness.counters.transports, 1);
});

test("cross-origin redirects drop credentials and keep resolving", async () => {
  const harness = createHarness();
  harness.respond((hop) =>
    hop.url === "https://a.example/" ? redirectTo("https://b.example/") : okResponse()
  );

  await harness.run({ url: "https://a.example/", authType: "bearer", authToken: "secret-token" });

  assert.equal(harness.hops.length, 2);
  assert.equal(harness.hops[0].headers.Authorization, "Bearer secret-token");
  assert.equal(harness.hops[1].headers.Authorization, undefined);
  assert.equal(harness.counters.resolves, 2);
});

test("same-origin redirects keep the authorization header", async () => {
  const harness = createHarness();
  harness.respond((hop) =>
    hop.url === "https://a.example/start" ? redirectTo("https://a.example/next") : okResponse()
  );

  await harness.run({ url: "https://a.example/start", authType: "bearer", authToken: "keep-me" });

  assert.equal(harness.hops[1].headers.Authorization, "Bearer keep-me");
});

test("301 after POST switches to GET without a body and 307 keeps both", async () => {
  const moved = createHarness();
  moved.respond((hop) =>
    hop.url === "https://origin.example/" ? redirectTo("https://moved.example/", 301) : okResponse()
  );

  await moved.run({
    url: "https://origin.example/",
    method: "POST",
    body: '{"a":1}',
    headers: { "Content-Type": "application/json" },
  });

  assert.equal(moved.hops[1].method, "GET");
  assert.equal(moved.hops[1].body, undefined);

  const temporary = createHarness();
  temporary.respond((hop) =>
    hop.url === "https://origin.example/" ? redirectTo("https://kept.example/", 307) : okResponse()
  );

  await temporary.run({ url: "https://origin.example/", method: "POST", body: '{"a":1}' });

  assert.equal(temporary.hops[1].method, "POST");
  assert.equal(temporary.hops[1].body, '{"a":1}');
});

test("public JSON responses keep the existing output shape", async () => {
  const harness = createHarness();
  harness.respond({
    status: 200,
    statusText: "OK",
    headers: { "content-type": "application/json", "x-request-id": "req-1" },
    body: '{"ok":true}',
  });

  const result = await harness.run({ url: "https://api.example.com/users" });

  assert.deepEqual(result.outputs, {
    status: 200,
    statusText: "OK",
    headers: { "content-type": "application/json", "x-request-id": "req-1" },
    data: { ok: true },
  });
  assert.equal(harness.hops[0].url, "https://api.example.com/users");
  assert.equal(harness.hops[0].address, PUBLIC_ADDRESS);
  assert.equal(harness.hops[0].servername, "api.example.com");
  assert.equal(harness.counters.resolves, 1);
});

test("text responses stay strings", async () => {
  const harness = createHarness();
  harness.respond({ status: 200, statusText: "OK", headers: {}, body: "plain text" });

  const result = await harness.run({ url: "https://api.example.com/text" });

  assert.equal(result.outputs.data, "plain text");
});

test("a public IP literal bypasses the resolver and pins the servername", async () => {
  const harness = createHarness();

  await harness.run({ url: "https://93.184.216.34/" });

  assert.equal(harness.counters.resolves, 0);
  assert.equal(harness.hops[0].address, PUBLIC_ADDRESS);
  assert.equal(harness.hops[0].servername, PUBLIC_ADDRESS);
});

test("an allowed IPv6 literal keeps its brackets in the request URL", async () => {
  const harness = createHarness();

  await harness.run({ url: "https://[2606:4700::1111]/" });

  assert.equal(harness.counters.resolves, 0);
  assert.equal(harness.hops[0].url, "https://[2606:4700::1111]/");
  assert.equal(harness.hops[0].address, "2606:4700::1111");
  assert.equal(harness.hops[0].servername, "2606:4700::1111");
});

test("the Host header authority comes from the validated URL", () => {
  assert.equal(authorityOf(new URL("https://[2606:4700::1111]/")), "[2606:4700::1111]");
  assert.equal(authorityOf(new URL("http://example.com:443/")), "example.com:443");
  assert.equal(authorityOf(new URL("https://example.com:8443/")), "example.com:8443");
  assert.equal(authorityOf(new URL("https://example.com/")), "example.com");
  assert.equal(authorityOf(new URL("https://example.com:443/")), "example.com");
  assert.equal(authorityOf(new URL("http://example.com:80/")), "example.com");
});

test("headers are forwarded without a caller supplied Host header", async () => {
  const harness = createHarness();

  await harness.run({
    url: "https://api.example.com/",
    headers: { "X-Trace": "trace-1", Host: "evil.example" },
  });

  assert.equal(harness.hops[0].headers["X-Trace"], "trace-1");
  assert.equal(harness.hops[0].headers.Host, undefined);
  assert.equal(harness.hops[0].headers.host, undefined);
});

test("POST bodies and the json content type reach the transport", async () => {
  const harness = createHarness();

  await harness.run({
    url: "https://api.example.com/items",
    method: "post",
    body: '{"name":"x"}',
  });

  assert.equal(harness.hops[0].method, "POST");
  assert.equal(harness.hops[0].body, '{"name":"x"}');
  assert.equal(harness.hops[0].headers["Content-Type"], "application/json");
});

test("api_key auth in the query still appends the encoded key", async () => {
  const harness = createHarness();

  await harness.run({
    url: "https://api.example.com/users?page=1",
    authType: "api_key",
    authApiKey: "abc 123",
    authKeyName: "api_key",
    authKeyLocation: "query",
  });

  assert.equal(harness.hops[0].url, "https://api.example.com/users?page=1&api_key=abc%20123");
});

test("api_key auth in a header is dropped on an origin change", async () => {
  const harness = createHarness();
  harness.respond((hop) =>
    hop.url === "https://a.example/" ? redirectTo("https://b.example/") : okResponse()
  );

  await harness.run({
    url: "https://a.example/",
    authType: "api_key",
    authApiKey: "key-1",
    authKeyName: "X-Api-Key",
  });

  assert.equal(harness.hops[0].headers["X-Api-Key"], "key-1");
  assert.equal(harness.hops[1].headers["X-Api-Key"], undefined);
});

test("plain http and the explicit default https port are accepted", async () => {
  const httpHarness = createHarness();
  await httpHarness.run({ url: "http://example.com/" });
  assert.equal(httpHarness.counters.transports, 1);

  const httpsHarness = createHarness();
  await httpsHarness.run({ url: "https://example.com:443/" });
  assert.equal(httpsHarness.counters.transports, 1);
  assert.equal(httpsHarness.hops[0].servername, "example.com");
});

test("the http.request seed entry is workflow-only", () => {
  const seed = readSource("src/scripts/seed.ts");
  const match = seed.match(/fnKey: "http\.request"[\s\S]*?\n {2}\},/);
  assert.ok(match, "http.request seed entry not found");
  const entry = match[0];

  assert.match(entry, /scope: "workflow"/);
  assert.match(entry, /publicTool: false/);
  assert.doesNotMatch(entry, /publicTool: true/);
});

test("chat and chatbot surfaces still require chat or all scope", () => {
  const chat = readSource("src/services/chat.service.ts");
  const scopeFilter = /scope: mongoose\.trusted\(\{ \$in: \["chat", "all"\] \}\)/;
  const scopeFilterCount = /scope: mongoose\.trusted\(\{ \$in: \["chat", "all"\] \}\)/g;

  assert.equal((chat.match(scopeFilterCount) ?? []).length, 3);

  for (const file of [
    "src/routes/node-definitions.routes.ts",
    "src/services/chatbot.service.ts",
    "src/services/chatbot-chat.service.ts",
  ]) {
    assert.match(readSource(file), scopeFilter);
  }
});

test("the http request path never uses fetch or undici", () => {
  for (const file of [
    "src/workflow/http/url-policy.ts",
    "src/workflow/http/safe-request.ts",
    "src/workflow/http/node-http-transport.ts",
    "src/workflow/executors/http-request.executor.ts",
  ]) {
    const source = readSource(file);
    assert.doesNotMatch(source, /\bfetch\s*\(/, `${file} must not call fetch`);
    assert.doesNotMatch(source, /undici/, `${file} must not use undici`);
  }

  assert.equal(typeof nodeHttpTransport, "function");
});
