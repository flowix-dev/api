import { Request, Response } from "express";
import {
  OAUTH_CONNECT_ERROR_MESSAGE,
  buildAuthUrl,
  deleteCredential,
  getCredentialStatus,
  handleCallback,
  hashOAuthState,
} from "../services/credential.service";
import { CredentialProvider } from "../interfaces/Credential";
import { OAuthState } from "../models/OAuthState";
import { logServerError } from "../utils/errorLog";

const OAUTH_STATE_PATTERN = /^[0-9a-f]{64}$/;
const INVALID_STATE_MESSAGE = "Invalid or expired state";

function parseProvider(value: string | undefined): CredentialProvider | null {
  if (
    value === "gmail" ||
    value === "outlook" ||
    value === "google" ||
    value === "slack" ||
    value === "discord" ||
    value === "whatsapp"
  ) {
    return value;
  }
  return null;
}

export async function getAuthUrl(req: Request, res: Response): Promise<void> {
  try {
    const provider = parseProvider(req.params.provider as string);
    if (!provider) {
      res.status(400).json({ message: "Invalid provider" });
      return;
    }
    const url = await buildAuthUrl(provider, req.user!.userId);
    res.json({ url });
  } catch (error: unknown) {
    logServerError("getAuthUrl", error);
    res.status(400).json({ message: "Failed to build auth URL" });
  }
}

export async function oauthCallback(req: Request, res: Response): Promise<void> {
  try {
    const provider = parseProvider(req.params.provider as string);
    const rawCode = req.query.code;
    const code = typeof rawCode === "string" ? rawCode : null;
    if (!provider || !code) {
      res.status(400).send("Missing provider or code");
      return;
    }

    const state = req.query.state;
    if (typeof state !== "string" || !OAUTH_STATE_PATTERN.test(state)) {
      res.status(401).send(INVALID_STATE_MESSAGE);
      return;
    }

    let record: Awaited<ReturnType<typeof OAuthState.findOneAndDelete>>;
    try {
      record = await OAuthState.findOneAndDelete({
        stateHash: hashOAuthState(state),
        provider,
      });
    } catch (error: unknown) {
      logServerError("oauthCallback", error);
      res.status(400).send(OAUTH_CONNECT_ERROR_MESSAGE);
      return;
    }
    const hasValidUser = record !== null && typeof record.userId?.toString === "function";
    const expiresAt = record?.expiresAt;
    const isExpired = typeof expiresAt?.getTime !== "function" || expiresAt.getTime() <= Date.now();
    if (!record || record.provider !== provider || isExpired || !hasValidUser) {
      res.status(401).send(INVALID_STATE_MESSAGE);
      return;
    }

    await handleCallback(
      record.userId.toString(),
      provider,
      code,
      record.codeVerifier ?? undefined
    );
    res.redirect(`${process.env.CORS_ORIGIN || "http://localhost:3000"}/profile`);
  } catch (error: unknown) {
    logServerError("oauthCallback", error);
    res.status(400).send(OAUTH_CONNECT_ERROR_MESSAGE);
  }
}

export async function getStatus(req: Request, res: Response): Promise<void> {
  try {
    const provider = parseProvider(req.params.provider as string);
    if (!provider) {
      res.status(400).json({ message: "Invalid provider" });
      return;
    }
    const status = await getCredentialStatus(req.user!.userId, provider);
    res.json({ provider, ...status });
  } catch (error: unknown) {
    logServerError("getStatus", error);
    res.status(400).json({ message: "Failed to get status" });
  }
}

export async function removeCredential(req: Request, res: Response): Promise<void> {
  try {
    const provider = parseProvider(req.params.provider as string);
    if (!provider) {
      res.status(400).json({ message: "Invalid provider" });
      return;
    }
    await deleteCredential(req.user!.userId, provider);
    res.json({ message: "Credential removed" });
  } catch (error: unknown) {
    logServerError("removeCredential", error);
    res.status(400).json({ message: "Failed to remove credential" });
  }
}
