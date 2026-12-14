import { Request, Response, NextFunction } from "express";
import { User } from "../models/User";
import { verifyAccessToken, isValidTokenPayload, TokenPayload } from "../utils/jwt";

declare module "express" {
  interface Request {
    user?: TokenPayload;
  }
}

export async function loadActiveAccessPayload(payload: TokenPayload): Promise<TokenPayload | null> {
  const user = await User.findById(payload.userId).select("tokenVersion").lean();
  if (!user || Number(user.tokenVersion ?? 0) !== payload.tokenVersion) {
    return null;
  }
  return payload;
}

export async function authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token =
    req.cookies?.accessToken ||
    (req.headers.authorization?.startsWith("Bearer ")
      ? req.headers.authorization.split(" ")[1]
      : null);

  if (!token) {
    res.status(401).json({ message: "Authorization token is required" });
    return;
  }

  let payload: TokenPayload;
  try {
    const verified = verifyAccessToken(token);
    if (!isValidTokenPayload(verified)) {
      res.status(401).json({ message: "Invalid or expired token" });
      return;
    }
    payload = verified;
  } catch {
    res.status(401).json({ message: "Invalid or expired token" });
    return;
  }

  try {
    const active = await loadActiveAccessPayload(payload);
    if (!active) {
      res.status(401).json({ message: "Invalid or expired token" });
      return;
    }
    req.user = active;
    next();
  } catch {
    res.status(500).json({ message: "Authentication failed" });
  }
}
