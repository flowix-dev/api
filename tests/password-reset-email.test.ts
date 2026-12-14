import assert from "node:assert/strict";
import test from "node:test";

process.env.ACCESS_TOKEN_SECRET ??= "test-access-token-secret";
process.env.REFRESH_TOKEN_SECRET ??= "test-refresh-token-secret";

interface EmailModules {
  email: typeof import("../src/utils/email");
}

let cached: EmailModules | null = null;

async function load(): Promise<EmailModules> {
  if (!cached) {
    const email = await import("../src/utils/email");
    cached = { email };
  }
  return cached;
}

test("escapeHtml escapes ampersand first and all HTML metacharacters", async () => {
  const { email } = await load();

  assert.equal(email.escapeHtml("&<>\"'"), "&amp;&lt;&gt;&quot;&#39;");
  assert.equal(email.escapeHtml("&lt;"), "&amp;lt;");
  assert.equal(email.escapeHtml("plain"), "plain");
});

test("password reset email escapes firstName and resetUrl in HTML", async () => {
  const { email } = await load();
  const sent: Array<import("../src/utils/email").MailMessage> = [];
  email.setMailTransport({
    sendMail: async (message) => {
      sent.push(message);
      return {};
    },
  });
  try {
    await email.sendPasswordResetEmail({
      to: "user@example.com",
      resetToken: "tok&\"'<>",
      firstName: "<img src=x onerror=alert(1)>",
    });

    assert.equal(sent.length, 1);
    const message = sent[0];
    assert.equal(message.to, "user@example.com");
    assert.equal(message.from, '"Flowix" <noreply@flowix.com>');
    assert.equal(message.subject, "Password Reset Request");
    assert.ok(message.html.includes("Hi &lt;img src=x onerror=alert(1)&gt;,"));
    assert.equal(message.html.includes("<img"), false);
    assert.ok(message.html.includes("&lt;img src=x onerror=alert(1)&gt;"));
    const hrefMatch = message.html.match(/href="([^"]*)"/);
    assert.ok(hrefMatch);
    const href = hrefMatch[1];
    assert.ok(href.includes("token=tok&amp;&quot;&#39;&lt;&gt;"));
    assert.equal(href.includes("&\"'"), false);
  } finally {
    email.setMailTransport(null);
  }
});

test("password reset email keeps a normal name, token and subject intact", async () => {
  const { email } = await load();
  const sent: Array<import("../src/utils/email").MailMessage> = [];
  email.setMailTransport({
    sendMail: async (message) => {
      sent.push(message);
      return {};
    },
  });
  try {
    await email.sendPasswordResetEmail({
      to: "ana@example.com",
      resetToken: "abc123token",
      firstName: "Ana",
    });

    assert.equal(sent.length, 1);
    const message = sent[0];
    assert.equal(message.to, "ana@example.com");
    assert.equal(message.from, '"Flowix" <noreply@flowix.com>');
    assert.equal(message.subject, "Password Reset Request");
    assert.ok(message.html.includes("Hi Ana,"));
    assert.ok(
      message.html.includes('href="http://localhost:3000/reset-password?token=abc123token"')
    );
    const built = email.buildPasswordResetEmailHtml({
      firstName: "Ana",
      resetUrl: "http://localhost:3000/reset-password?token=abc123token",
    });
    assert.equal(built, message.html);
  } finally {
    email.setMailTransport(null);
  }
});
