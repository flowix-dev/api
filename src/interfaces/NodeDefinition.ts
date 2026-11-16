import { Types } from "mongoose";
import { LocalizedText } from "./LocalizedText";
import { INodePort } from "./NodePort";

export interface INodeDefinition {
  _id: Types.ObjectId;
  name: string;
  title: LocalizedText;
  fnKey: string;
  category: string;
  description?: LocalizedText;
  version: number;
  scope: "workflow" | "chat" | "all";
  publicTool?: boolean;
  activationMode?: "all" | "any";
  inputs: INodePort[];
  outputs: INodePort[];
  createdAt: Date;
  updatedAt: Date;
}
