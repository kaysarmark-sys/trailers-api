import axios from "axios";
import { load as loadCheerio } from "cheerio";
import path from "node:path";
import downloadFile from "../../utils/download-file.js";
import { matchesSeason } from "../season.js";
import { log } from "../../utils/log.js";

const imdbClient = axios.create({
  timeout: 8_000,
  headers: {
    "user-agent":
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
  },
});

async function findSeriesPage(name, year) {
  if (!name || !year) return null;
  const query = encodeURIComponent(name.normalize("NFC").toLowerCase());
  const { data } = await imdbClient.get(`https://v3.sg.media-imdb.com/suggestion/x/${query}.json`);
  const shows = (data?.d ?? []).filter((item) => /^tt\d+$/.test(item.id) &&
    item.l?.normalize("NFC").toLowerCase() === name.normalize("NFC").toLowerCase() &&
    item.y === Number(year) && ["tvSeries", "tvMiniSeries"].includes(item.qid));
  return shows.length === 1 ? `https://www.imdb.com/title/${shows[0].id}/videogallery/` : null;
}

export default async function imdb({
  name,
  year,
  outPath,
  trailerPage,
  onTrailerFound,
  lang,
  fullAudioTracks,
  season,
}) {
  log({
    type: "INFO",
    message: `IMDb | Starting...`,
  });

  if (!trailerPage && season != null) trailerPage = await findSeriesPage(name, year);
  if (!trailerPage) {
    log({
      type: "ERROR",
      message: `IMDb | Trailer not found.`,
    });

    return false;
  }

  if (onTrailerFound) {
    await onTrailerFound(trailerPage);
  }

  const text = await imdbClient.get(trailerPage);
  const $ = loadCheerio(text.data);
  const nextData = $("script#__NEXT_DATA__").text();
  const json = nextData ? JSON.parse(nextData) : null;
  const videos = json?.props?.pageProps?.contentData?.categories
    ?.find((c) => c.id === "videos")
    ?.section?.items?.map((i) => i.video)
    ?.filter((v) => /^vi\d+$/.test(v?.id ?? "") && v.contentType?.id?.includes("trailer"));

  if (!videos || !videos.length) {
    log({
      type: "ERROR",
      message: `IMDb | Trailer not found.`,
    });

    return false;
  }

  const ranked = season == null ? videos : [...videos].sort((a, b) =>
    Number(matchesSeason(b.name?.value ?? b.name, season)) - Number(matchesSeason(a.name?.value ?? a.name, season))
  ).slice(0, 12);
  const videoUrls = ranked.map((v) => `https://www.imdb.com/video/${v.id}/`);

  const downloadedVideos = [];

  for (let i = 0; i < videoUrls.length; i++) {
    log({
      type: "INFO",
      message: `IMDb | Downloading video ${i + 1} of ${videoUrls.length}...`,
    });
    const videoUrl = videoUrls[i];
    const resultVideoPath = path.join(outPath, `trailer-${i + 1}.mp4`);

    const downloaded = await downloadVideoPage({
      url: videoUrl,
      outPath: resultVideoPath,
      i,
      season,
    });

    if (!downloaded) continue;

    downloadedVideos.push({
      title: downloaded.title,
      path: downloaded.path,
      subtitles: [],
    });
  }

  if (!downloadedVideos.length) {
    log({
      type: "ERROR",
      message: `IMDb | No videos found.`,
    });

    return false;
  }

  return downloadedVideos;
}

async function downloadVideoPage({ url, outPath, i, season }) {
  const text = await imdbClient.get(url);
  const $ = loadCheerio(text.data);
  const nextData = $("script#__NEXT_DATA__").text();
  const json = nextData ? JSON.parse(nextData) : null;
  const video = json?.props?.pageProps?.videoPlaybackData?.video;

  if (!video) return false;
  const title = video.name?.value;
  if (season != null && !matchesSeason(title, season) && !matchesSeason(video.description?.value, season)) return false;

  const playbackURLs = video?.playbackURLs
    .filter((url) => url.videoMimeType !== "M3U8")
    .map((url) => ({
      ...url,
      displayName: {
        ...url.displayName,
        value: isNaN(url.displayName.value.replace("p", ""))
          ? undefined
          : Number(url.displayName.value.replace("p", "")),
      },
    }))
    .filter((url) => url.displayName?.value);

  if (!playbackURLs || !playbackURLs.length) return false;

  const bestQuality = playbackURLs.sort(
    (a, b) => b.displayName.value - a.displayName.value
  )[0];

  if (!bestQuality) return false;

  const videoUrl = bestQuality.url;
  if (!videoUrl) return false;

  await downloadFile({
    url: videoUrl,
    path: outPath,
  });

  return { title: title || `Trailer ${i + 1}`, path: outPath };
}
