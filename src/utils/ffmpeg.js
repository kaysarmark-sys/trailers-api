import { createRequire } from "node:module";
import ffmpeg from "fluent-ffmpeg";
import ffmpegPath from "ffmpeg-static";

const require = createRequire(import.meta.url);
const FfprobePath = process.platform === "linux" && process.arch === "x64"
  ? require.resolve("@ffprobe-installer/linux-x64/ffprobe")
  : require("@ffprobe-installer/ffprobe").path;

ffmpeg.setFfmpegPath(ffmpegPath);
ffmpeg.setFfprobePath(FfprobePath);

export default ffmpeg;
export { ffmpegPath, FfprobePath };
