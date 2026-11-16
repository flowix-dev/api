import { Schema } from "mongoose";
import { LocalizedText } from "../interfaces/LocalizedText";

export const LocalizedTextSchema = new Schema<LocalizedText>(
  {
    en: {
      type: String,
      trim: true,
      default: "",
    },
    es: {
      type: String,
      trim: true,
      default: "",
    },
  },
  {
    _id: false,
  }
);
