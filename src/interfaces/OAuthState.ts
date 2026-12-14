import { Types } from "mongoose";
import { CredentialProvider } from "./Credential";

export interface IOAuthState {
  stateHash: string;
  userId: Types.ObjectId;
  provider: CredentialProvider;
  codeVerifier: string | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}
