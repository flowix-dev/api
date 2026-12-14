import { S3Client } from "@aws-sdk/client-s3";

let client: S3Client | null = null;

export function getS3Client(): S3Client {
  const accessKey = (process.env.S3_ACCESS_KEY ?? "").trim();
  const secretKey = (process.env.S3_SECRET_KEY ?? "").trim();
  const missing: string[] = [];
  if (accessKey.length === 0) {
    missing.push("S3_ACCESS_KEY");
  }
  if (secretKey.length === 0) {
    missing.push("S3_SECRET_KEY");
  }
  if (missing.length > 0) {
    throw new Error(`Missing S3 credentials: ${missing.join(", ")}`);
  }

  if (!client) {
    client = new S3Client({
      region: process.env.S3_REGION || "us-east-1",
      endpoint: process.env.S3_ENDPOINT || "http://localhost:4566",
      forcePathStyle: true,
      credentials: {
        accessKeyId: accessKey,
        secretAccessKey: secretKey,
      },
    });
  }

  return client;
}
