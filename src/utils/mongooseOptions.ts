import mongoose from "mongoose";

export function applyMongooseOptions(): void {
  mongoose.set("sanitizeFilter", true);
}
