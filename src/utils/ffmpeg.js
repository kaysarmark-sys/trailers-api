import ffmpeg from 'fluent-ffmpeg';
import ffmpegPath from 'ffmpeg-static';
import ffprobe from '@ffprobe-installer/ffprobe';
const FfprobePath = ffprobe.path;

ffmpeg.setFfmpegPath(ffmpegPath);
ffmpeg.setFfprobePath(FfprobePath);

export default ffmpeg;
export { ffmpegPath, FfprobePath }