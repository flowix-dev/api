import { model, Schema } from "mongoose";
import { IOAuthState } from "../interfaces/OAuthState";

const oauthStateSchema = new Schema<IOAuthState>(
  {
    stateHash: {
      type: String,
      required: true,
      unique: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    provider: {
      type: String,
      required: true,
      enum: ["gmail", "outlook", "google", "slack", "discord", "whatsapp"],
    },
    codeVerifier: {
      type: String,
      default: null,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  { timestamps: true }
);

oauthStateSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const OAuthState = model<IOAuthState>("OAuthState", oauthStateSchema);
