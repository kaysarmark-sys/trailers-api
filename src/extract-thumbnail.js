import path from "node:path";
import ffmpeg from "./utils/ffmpeg.js";
import { v4 as uuid } from "uuid";
import { uploadFile } from "./upload-file.js";

export default async function extractThumbnail(videoPath, outPath, key) {
  const fileName = `${uuid()}-thumbnail.jpg`;
  const tempThumbnailPath = path.join(outPath, fileName);

  await new Promise((resolve, reject) => {
    ffmpeg(videoPath)
      .on("error", reject)
      .on("end", resolve)
      .screenshots({
        timestamps: ["00:00:05"],
        filename: fileName,
        folder: outPath,
        size: "1920x1080",
      });
  });

  const url = await uploadFile(tempThumbnailPath, key);
  return url;
}
