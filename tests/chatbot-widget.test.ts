import assert from "node:assert/strict";
import test from "node:test";
import { runInContext, createContext } from "node:vm";
import { buildEmbedScript } from "../src/chatbot-widget";

class FakeStyle {
  background = "";
  bottom = "";
  right = "";
  left = "";
  display = "";
  cssText = "";
  height = "";
  customProperties: Record<string, string> = {};

  setProperty(name: string, value: string): void {
    this.customProperties[name] = value;
  }

  snapshot(): string[] {
    return [
      this.background,
      this.bottom,
      this.right,
      this.left,
      this.display,
      this.cssText,
      this.height,
      ...Object.values(this.customProperties),
    ];
  }
}

class FakeElement {
  tagName: string;
  className = "";
  style = new FakeStyle();
  attributes = new Map<string, string>();
  children: FakeElement[] = [];
  textContent = "";
  rows = 0;
  placeholder = "";
  type = "";
  title = "";
  value = "";
  scrollTop = 0;
  scrollHeight = 0;
  files: unknown[] | null = null;
  private markup = "";
  private queryResults = new Map<string, FakeElement>();

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  get innerHTML(): string {
    if (this.markup) {
      return this.markup;
    }
    return this.textContent.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  set innerHTML(value: string) {
    this.markup = value;
  }

  appendChild(child: FakeElement): FakeElement {
    this.children.push(child);
    return child;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(_type: string, _handler: unknown): void {}

  querySelector(selector: string): FakeElement {
    let result = this.queryResults.get(selector);
    if (!result) {
      result = new FakeElement("button");
      this.queryResults.set(selector, result);
    }
    return result;
  }

  remove(): void {}

  click(): void {}

  focus(): void {}

  snapshot(): string[] {
    const values = [
      this.tagName,
      this.className,
      this.textContent,
      this.innerHTML,
      this.placeholder,
      this.title,
      ...this.attributes.keys(),
      ...this.attributes.values(),
      ...this.style.snapshot(),
    ];
    for (const child of this.children) {
      values.push(...child.snapshot());
    }
    return values;
  }
}

interface FakeScript {
  getAttribute(name: string): string | null;
}

interface WidgetHarness {
  styles: FakeElement[];
  body: FakeElement;
  root: FakeElement;
  consoleErrors: string[];
  fetchUrls: string[];
}

async function runWidget(widgetConfig: Record<string, unknown>): Promise<WidgetHarness> {
  const chatbotId = "64b000000000000000000001";
  const token = "0123456789abcdef".repeat(3);
  const script = buildEmbedScript({
    apiUrl: "https://api.flowix.test/api",
    chatbotId,
  });

  const styles: FakeElement[] = [];
  const head = new FakeElement("head");
  head.appendChild = (child: FakeElement): FakeElement => {
    styles.push(child);
    return child;
  };
  const body = new FakeElement("body");
  const root = new FakeElement("html");
  const embedScript: FakeScript = {
    getAttribute(name: string): string | null {
      if (name === "data-chatbot") {
        return chatbotId;
      }
      if (name === "data-token") {
        return token;
      }
      return null;
    },
  };
  const consoleErrors: string[] = [];
  const fetchUrls: string[] = [];
  const storage = new Map<string, string>();

  const sandbox: Record<string, unknown> = {
    window: { location: { origin: "https://site.test" } },
    document: {
      readyState: "complete",
      documentElement: root,
      head,
      body,
      createElement: (tagName: string): FakeElement => new FakeElement(tagName),
      querySelectorAll: (_selector: string): FakeScript[] => [embedScript],
      addEventListener: (_type: string, _handler: unknown): void => {},
    },
    localStorage: {
      getItem: (key: string): string | null => storage.get(key) ?? null,
      setItem: (key: string, value: string): void => {
        storage.set(key, value);
      },
    },
    fetch: (url: string): Promise<{ ok: boolean; json: () => Promise<unknown> }> => {
      fetchUrls.push(url);
      return Promise.resolve({
        ok: true,
        json: async () => ({ chatbot: widgetConfig }),
      });
    },
    console: {
      error: (...args: unknown[]): void => {
        consoleErrors.push(args.map((arg) => String(arg)).join(" "));
      },
      warn: (...args: unknown[]): void => {
        consoleErrors.push(args.map((arg) => String(arg)).join(" "));
      },
      log: (...args: unknown[]): void => {
        consoleErrors.push(args.map((arg) => String(arg)).join(" "));
      },
    },
  };

  runInContext(script, createContext(sandbox));
  await new Promise<void>((resolve) => setImmediate(() => resolve()));
  await new Promise<void>((resolve) => setImmediate(() => resolve()));

  return { styles, body, root, consoleErrors, fetchUrls };
}

test("embed script uses a static custom property stylesheet without color concatenation", () => {
  const script = buildEmbedScript({
    apiUrl: "https://api.flowix.test/api",
    chatbotId: "64b000000000000000000001",
  });

  assert.match(script, /--flowix-primary:#010a35/);
  assert.match(script, /var\(--flowix-primary\)/);
  assert.match(script, /setProperty\('--flowix-primary', color\)/);
  assert.equal(script.includes("+ color +"), false);
  assert.equal(/\+\s*color\s*\+/.test(script), false);

  const styleBlock = script.slice(
    script.indexOf("style.textContent = ["),
    script.indexOf("].join('')")
  );
  assert.ok(styleBlock.includes("var(--flowix-primary)"));
  assert.equal(styleBlock.includes("+"), false);
  assert.equal(styleBlock.includes("$"), false);
  assert.equal(styleBlock.includes("' +"), false);
});

test("widget sets a valid primary color through the CSS custom property", async () => {
  const harness = await runWidget({
    name: "Soporte",
    primaryColor: "#A1b2C3",
    position: "bottom-left",
  });

  assert.deepEqual(harness.consoleErrors, []);
  assert.equal(harness.fetchUrls.length, 1);
  assert.equal(harness.styles.length, 1);
  assert.ok(harness.styles[0]?.textContent.includes("var(--flowix-primary)"));
  assert.equal(harness.root.style.customProperties["--flowix-primary"], "#A1b2C3");

  const wrap = harness.body.children[0];
  assert.ok(wrap);
  assert.equal(wrap.style.left, "16px");
  assert.equal(wrap.style.right, "auto");
  assert.ok(wrap.snapshot().includes("var(--flowix-primary)"));
});

test("widget falls back to defaults and never emits an injection payload", async () => {
  const payload = "#fff}body{display:none}";
  const harness = await runWidget({
    name: "Soporte",
    primaryColor: payload,
    position: "top;display:none",
  });

  assert.deepEqual(harness.consoleErrors, []);
  assert.equal(harness.root.style.customProperties["--flowix-primary"], "#010a35");
  assert.equal(harness.styles.length, 1);
  assert.ok(harness.styles[0]?.textContent.includes("--flowix-primary:#010a35"));

  const wrap = harness.body.children[0];
  assert.ok(wrap);
  assert.equal(wrap.style.right, "16px");
  assert.equal(wrap.style.left, "auto");

  const emitted = [
    ...harness.styles.flatMap((element) => element.snapshot()),
    ...wrap.snapshot(),
    ...harness.root.style.snapshot(),
  ].join(" ");
  assert.equal(emitted.includes(payload), false);
  assert.equal(emitted.includes("display:none"), false);
});

test("widget falls back for missing or legacy invalid colors and positions", async () => {
  for (const config of [
    { name: "Sin color" },
    { name: "Legacy", primaryColor: "#gggggg", position: "top-left" },
    { name: "Non-string", primaryColor: 42, position: 7 },
  ]) {
    const harness = await runWidget(config);
    assert.deepEqual(harness.consoleErrors, []);
    assert.equal(harness.root.style.customProperties["--flowix-primary"], "#010a35");
    const wrap = harness.body.children[0];
    assert.ok(wrap);
    assert.equal(wrap.style.right, "16px");
    assert.equal(wrap.style.left, "auto");
  }
});
