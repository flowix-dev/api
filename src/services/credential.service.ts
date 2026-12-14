import { createHash, randomBytes } from "crypto";
import { Credential } from "../models/Credential";
import { OAuthState } from "../models/OAuthState";
import { CredentialProvider } from "../interfaces/Credential";

export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
export const OAUTH_CONNECT_ERROR_MESSAGE = "Failed to connect account";

const PKCE_PROVIDERS: ReadonlySet<CredentialProvider> = new Set([
  "gmail",
  "google",
  "outlook",
  "discord",
]);

export function supportsPkce(provider: CredentialProvider): boolean {
  return PKCE_PROVIDERS.has(provider);
}

export function generateOAuthState(): string {
  return randomBytes(32).toString("hex");
}

export function hashOAuthState(state: string): string {
  return createHash("sha256").update(state).digest("hex");
}

function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge };
}

interface ProviderConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  authorizeUrl: string;
  tokenUrl: string;
  scope: string;
  profileUrl: string;
  refreshScope?: string;
}

const GOOGLE = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";

function getConfig(provider: CredentialProvider): ProviderConfig {
  if (provider === "gmail") {
    return {
      clientId: process.env.GOOGLE_CLIENT_ID || "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
      redirectUri: process.env.GOOGLE_REDIRECT_URI || "",
      authorizeUrl: GOOGLE,
      tokenUrl: GOOGLE_TOKEN,
      scope:
        "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send",
      profileUrl: "https://gmail.googleapis.com/gmail/v1/users/me/profile",
    };
  }
  if (provider === "google") {
    return {
      clientId: process.env.GOOGLE_CLIENT_ID || "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
      redirectUri: process.env.GOOGLE_REDIRECT_URI_GOOGLE || "",
      authorizeUrl: GOOGLE,
      tokenUrl: GOOGLE_TOKEN,
      scope: [
        "https://www.googleapis.com/auth/spreadsheets",
        "https://www.googleapis.com/auth/documents",
        "https://www.googleapis.com/auth/presentations",
        "https://www.googleapis.com/auth/drive.file",
      ].join(" "),
      profileUrl: "https://www.googleapis.com/oauth2/v2/userinfo",
      refreshScope: "offline_access",
    };
  }
  if (provider === "slack") {
    return {
      clientId: process.env.SLACK_CLIENT_ID || "",
      clientSecret: process.env.SLACK_CLIENT_SECRET || "",
      redirectUri: process.env.SLACK_REDIRECT_URI || "",
      authorizeUrl: "https://slack.com/oauth/v2/authorize",
      tokenUrl: "https://slack.com/api/oauth.v2.access",
      scope: [
        "chat:write",
        "channels:history",
        "channels:read",
        "groups:history",
        "groups:read",
        "im:history",
        "im:read",
        "mpim:history",
        "mpim:read",
      ].join(" "),
      profileUrl: "https://slack.com/api/auth.test",
    };
  }
  if (provider === "discord") {
    return {
      clientId: process.env.DISCORD_CLIENT_ID || "",
      clientSecret: process.env.DISCORD_CLIENT_SECRET || "",
      redirectUri: process.env.DISCORD_REDIRECT_URI || "",
      authorizeUrl: "https://discord.com/api/oauth2/authorize",
      tokenUrl: "https://discord.com/api/oauth2/token",
      scope: "bot identify",
      profileUrl: "https://discord.com/api/users/@me",
    };
  }
  if (provider === "whatsapp") {
    return {
      clientId: process.env.WHATSAPP_APP_ID || "",
      clientSecret: process.env.WHATSAPP_APP_SECRET || "",
      redirectUri: process.env.WHATSAPP_REDIRECT_URI || "",
      authorizeUrl: "https://www.facebook.com/v19.0/dialog/oauth",
      tokenUrl: "https://graph.facebook.com/v19.0/oauth/access_token",
      scope: " whatsapp_business_messaging",
      profileUrl: "https://graph.facebook.com/v19.0/me",
    };
  }
  return {
    clientId: process.env.MICROSOFT_CLIENT_ID || "",
    clientSecret: process.env.MICROSOFT_CLIENT_SECRET || "",
    redirectUri: process.env.MICROSOFT_REDIRECT_URI || "",
    authorizeUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scope: "Mail.Read Mail.Send offline_access User.Read",
    profileUrl: "https://graph.microsoft.com/v1.0/me",
  };
}

function assertConfigured(config: ProviderConfig): void {
  if (!config.clientId || !config.clientSecret || !config.redirectUri) {
    throw new Error("El proveedor no está configurado. Revisá las variables de entorno.");
  }
}

export async function buildAuthUrl(provider: CredentialProvider, userId: string): Promise<string> {
  const config = getConfig(provider);
  assertConfigured(config);
  const state = generateOAuthState();
  const pkce = supportsPkce(provider) ? createPkcePair() : null;
  await OAuthState.create({
    stateHash: hashOAuthState(state),
    userId,
    provider,
    codeVerifier: pkce?.codeVerifier ?? null,
    expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS),
  });
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: config.scope,
    access_type: "offline",
    prompt: "consent",
    state,
  });
  if (pkce) {
    params.set("code_challenge", pkce.codeChallenge);
    params.set("code_challenge_method", "S256");
  }
  return `${config.authorizeUrl}?${params.toString()}`;
}

async function exchangeCode(
  provider: CredentialProvider,
  code: string,
  codeVerifier?: string
): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
  const config = getConfig(provider);
  assertConfigured(config);
  const body = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: config.redirectUri,
    code,
    grant_type: "authorization_code",
  });
  if (typeof codeVerifier === "string" && codeVerifier.length > 0) {
    body.set("code_verifier", codeVerifier);
  }
  const response = await fetch(config.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const data = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!response.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || "OAuth exchange failed");
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? "",
    expiresIn: data.expires_in ?? 3600,
  };
}

async function fetchEmail(provider: CredentialProvider, accessToken: string): Promise<string> {
  const config = getConfig(provider);
  const response = await fetch(config.profileUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = (await response.json()) as {
    emailAddress?: string;
    mail?: string;
    userPrincipalName?: string;
  };
  return data.emailAddress || data.mail || data.userPrincipalName || "";
}

async function refreshAccessToken(
  provider: CredentialProvider,
  refreshToken: string
): Promise<{ accessToken: string; expiresIn: number }> {
  const config = getConfig(provider);
  const body = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
  const response = await fetch(config.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const data = (await response.json()) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!response.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || "Token refresh failed");
  }
  return { accessToken: data.access_token, expiresIn: data.expires_in ?? 3600 };
}

export async function handleCallback(
  userId: string,
  provider: CredentialProvider,
  code: string,
  codeVerifier?: string
): Promise<void> {
  const tokens = await exchangeCode(provider, code, codeVerifier);
  const email = await fetchEmail(provider, tokens.accessToken);
  const expiresAt = new Date(Date.now() + tokens.expiresIn * 1000);

  try {
    await Credential.findOneAndUpdate(
      { authorId: userId, provider },
      {
        $set: {
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken || null,
          expiresAt,
          email,
        },
      },
      { upsert: true, returnDocument: "after" }
    );
  } catch {
    throw new Error(OAUTH_CONNECT_ERROR_MESSAGE);
  }
}

export async function getCredentialStatus(
  userId: string,
  provider: CredentialProvider
): Promise<{ connected: boolean; email: string | null }> {
  const credential = await Credential.findOne({ authorId: userId, provider }).lean();
  return {
    connected: !!credential,
    email: credential?.email ?? null,
  };
}

export async function deleteCredential(
  userId: string,
  provider: CredentialProvider
): Promise<void> {
  await Credential.deleteOne({ authorId: userId, provider });
}

export async function getValidAccessToken(
  userId: string,
  provider: CredentialProvider
): Promise<{ accessToken: string; email: string }> {
  const credential = await Credential.findOne({ authorId: userId, provider });
  if (!credential) {
    throw new Error("Credenciales no conectadas");
  }

  const expired =
    credential.expiresAt === null || credential.expiresAt.getTime() - Date.now() < 60_000;

  if (expired && credential.refreshToken) {
    const refreshed = await refreshAccessToken(provider, credential.refreshToken);
    credential.accessToken = refreshed.accessToken;
    credential.expiresAt = new Date(Date.now() + refreshed.expiresIn * 1000);
    await credential.save();
  }

  return { accessToken: credential.accessToken, email: credential.email };
}
