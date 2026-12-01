import axios from "axios";
import { load as loadCheerio } from "cheerio";
import path from "node:path";
import downloadFile from "../../utils/download-file.js";
import { matchesSeason } from "../season.js";
import { log } from "../../utils/log.js";
import ffmpeg from "../../utils/ffmpeg.js";
import { canonicalImdbVideoPage, imdbSyndicationPage, imdbVideoId } from "./pages.js";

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

  const directPage = canonicalImdbVideoPage(trailerPage, season);
  await onTrailerFound?.(directPage ?? trailerPage);
  if (directPage) {
    const trailer = await downloadVideoPage({ url: directPage, outPath: path.join(outPath, "trailer-1.mp4"), i: 0, season });
    return trailer ? [{ ...trailer, subtitles: [] }] : false;
  }

  const $ = await fetchImdbPage(trailerPage);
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
  let pageError;
  let video;
  try {
    const $ = await fetchImdbPage(url);
    const nextData = $("script#__NEXT_DATA__").text();
    const json = nextData ? JSON.parse(nextData) : null;
    video = json?.props?.pageProps?.videoPlaybackData?.video;
  } catch (error) {
    pageError = error;
  }

  const title = video?.name?.value;
  if (video && season != null && !matchesSeason(title, season) && !matchesSeason(video.description?.value, season)) return false;
  const sources = (video?.playbackURLs ?? []).filter((source) =>
    source.videoMimeType !== "M3U8" && /^https:\/\//i.test(source.url ?? ""));
  const quality = (source) => Number.parseInt(source.displayName?.value, 10) || 0;
  const best = sources.sort((a, b) => quality(b) - quality(a))[0];
  if (best) {
    try {
      await downloadFile({ url: best.url, path: outPath, timeout: 20_000 });
      return { title: title || `Trailer ${i + 1}`, path: outPath };
    } catch (error) {
      pageError = error;
    }
  }

  const clip = imdbVideoId(new URL(url));
  const syndicated = await imdbPublishedVideo(clip);
  if (!syndicated) {
    if (pageError) throw pageError;
    return false;
  }
  if (season != null && !matchesSeason(syndicated.title, season)) return false;

  await new Promise((resolve, reject) => {
    ffmpeg(syndicated.url, { timeout: 75 })
      .inputOptions(["-rw_timeout", "12000000"])
      .outputOptions(["-map", "0:v:0", "-map", "0:a:0", "-c", "copy", "-metadata:s:a:0", "language=eng",
        "-t", "180", "-movflags", "+faststart"])
      .on("end", resolve)
      .on("error", reject)
      .save(outPath);
  });
  return { title: syndicated.title, path: outPath };
}

async function fetchImdbPage(url) {
  const { data, status } = await imdbClient.get(url);
  if (status === 202 || typeof data !== "string" || !data.trim()) {
    throw new Error(`IMDb did not return video metadata (HTTP ${status})`);
  }
  return loadCheerio(data);
}

async function imdbPublishedVideo(clip) {
  const partnerPage = imdbSyndicationPage(clip);
  if (!partnerPage) return null;
  const { data } = await imdbClient.get(partnerPage, { maxRedirects: 0 });
  const $ = loadCheerio(data);
  const canonical = $('link[rel="canonical"]').attr("href");
  if (!canonical || imdbVideoId(new URL(canonical)) !== clip) return null;

  const metadata = $('script[type="application/ld+json"]').toArray().flatMap((entry) => {
    try { return [JSON.parse($(entry).text())]; } catch { return []; }
  });
  const article = metadata.find((entry) => entry?.["@type"] === "NewsArticle");
  if (article?.creator?.name?.toUpperCase() !== "IMDB" || article.creator.url !== "https://www.imdb.com/") return null;
  const video = metadata.find((entry) => entry?.["@type"] === "VideoObject");
  if (!video?.contentUrl || typeof video.name !== "string" || !video.name.trim()) return null;

  const asset = new URL(video.contentUrl);
  if (asset.origin !== "https://video.media.yql.yahoo.com" ||
      !/^\/v1\/video\/sapi\/hlsstreams\/[\da-f-]+\.m3u8$/i.test(asset.pathname)) return null;
  return { title: video.name, url: asset.href };
}
