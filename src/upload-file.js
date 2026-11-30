import fs from "node:fs";
import path from "node:path";
import { put } from "@vercel/blob";
import mime from "mime-types";

export async function uploadFile(filePath, key) {
  const { url } = await put(key, fs.createReadStream(filePath), {
    access: "public",
    allowOverwrite: true,
    multipart: true,
    contentType: mime.lookup(path.basename(filePath)) || undefined,
  });
  return url;
}
