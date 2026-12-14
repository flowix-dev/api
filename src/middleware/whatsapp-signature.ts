import crypto from "crypto";
import { NextFunction, Request, Response } from "express";

const SIGNATURE_PATTERN = /^sha256=([0-9a-f]{64})$/;
const NOT_FOUND_MESSAGE = "Not Found";
const MISSING_SIGNATURE_MESSAGE = "Missing WhatsApp signature";
const INVALID_SIGNATURE_MESSAGE = "Invalid WhatsApp signature";

export function whatsappSignatureMatches(
  rawBody: Buffer,
  header: unknown,
  secret: string
): boolean {
  if (!Buffer.isBuffer(rawBody) || typeof header !== "string") {
    return false;
  }

  const match = SIGNATURE_PATTERN.exec(header);
  if (!match) {
    return false;
  }

  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest();
  const received = Buffer.from(match[1], "hex");

  return crypto.timingSafeEqual(expected, received);
}

export function verifyWhatsAppSignature(req: Request, res: Response, next: NextFunction): void {
  const secret = (process.env.WHATSAPP_APP_SECRET ?? "").trim();

  if (!secret) {
    res.status(404).json({ message: NOT_FOUND_MESSAGE });
    return;
  }

  const header = req.headers["x-hub-signature-256"];

  if (header === undefined || header === "" || Array.isArray(header)) {
    res.status(401).json({ message: MISSING_SIGNATURE_MESSAGE });
    return;
  }

  if (!Buffer.isBuffer(req.body) || !whatsappSignatureMatches(req.body, header, secret)) {
    res.status(401).json({ message: INVALID_SIGNATURE_MESSAGE });
    return;
  }

  next();
}
