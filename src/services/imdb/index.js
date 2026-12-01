import axios from "axios";
import { load as loadCheerio } from "cheerio";
import path from "node:path";
import downloadFile from "../../utils/download-file.js";
import { matchesSeason } from "../season.js";
import { log } from "../../utils/log.js";
import ffmpeg from "../../utils/ffmpeg.js";
import { canonicalImdbVideoPage, imdbSyndicationPage, imdbVideoId } from "./pages.js";
import { discoverPublishedTrailer, readPublishedTrailer } from "./syndication.js";
import { matchesPreviewSeason, promotionalLabel } from "../preview-metadata.js";

const imdbClient = axios.create({
  timeout: 8_000,
  headers: {
    "user-agent":
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
  },
});

function linkedSeason(video) {
  const value = Number(video?.primaryTitle?.series?.displayableEpisodeNumber?.displayableSeason?.season);
  return Number.isInteger(value) && value > 0 ? value : null;
}

async function matchingTitles(name, season) {
  if (!name) return [];
  const normalized = name.normalize("NFKC").trim().toLowerCase();
  const query = encodeURIComponent(normalized);
  const { data } = await imdbClient.get(`https://v3.sg.media-imdb.com/suggestion/x/${query}.json`);
  const type = season == null ? ["movie", "tvMovie"] : ["tvSeries", "tvMiniSeries"];
  return (data?.d ?? []).filter((item) => /^tt\d+$/.test(item.id) &&
    item.l?.normalize("NFKC").trim().toLowerCase() === normalized && type.includes(item.qid));
}

export default async function imdb({ name, year, outPath, trailerPage, onTrailerFound, season, direct = false }) {
  log({ type: "INFO", message: "IMDb | Starting..." });
  const titleName = name?.replace(/\s*\(\d{4}\)$/, "").trim();
  let titles;
  if (!trailerPage && titleName && year) {
    titles = await matchingTitles(titleName, season);
    const matches = titles.filter((item) => item.y === Number(year));
    if (matches.length === 1) trailerPage = `https://www.imdb.com/title/${matches[0].id}/videogallery/`;
  }
  if (!trailerPage) return false;

  const directPage = canonicalImdbVideoPage(trailerPage, season);
  await onTrailerFound?.(directPage ?? trailerPage);
  if (directPage) {
    const trailer = await downloadVideoPage({ url: directPage, outPath: direct ? null : path.join(outPath, "trailer-1.mp4"), i: 0, season, direct });
    return trailer ? [{ ...trailer, subtitles: [] }] : false;
  }

  let nativeError;
  let videos = [];
  const downloaded = [];
  try {
    const $ = await fetchImdbPage(trailerPage);
    const nextData = $("script#__NEXT_DATA__").text();
    const json = nextData ? JSON.parse(nextData) : null;
    videos = (json?.props?.pageProps?.contentData?.categories
      ?.find((category) => category.id === "videos")?.section?.items ?? [])
      .map((item) => item.video)
      .filter((clip) => /^vi\d+$/.test(clip?.id ?? "") && (direct
        ? promotionalLabel(`${clip.contentType?.id ?? ""} ${clip.name?.value ?? clip.name ?? ""}`.replaceAll("_", " "))
        : /trailer|teaser/i.test(clip.contentType?.id ?? "")));
    const seasonScore = (clip) => linkedSeason(clip) === season ? 2 : Number(matchesSeason(clip.name?.value ?? clip.name, season));
    const ranked = season == null ? videos : videos.filter(clip => !direct || linkedSeason(clip) == null || linkedSeason(clip) === season)
      .sort((a, b) => seasonScore(b) - seasonScore(a)).slice(0, 12);
    for (const [i, clip] of (direct ? ranked.slice(0, 4) : ranked).entries()) {
      try {
        const trailer = await downloadVideoPage({
          url: `https://www.imdb.com/video/${clip.id}/`,
          outPath: direct ? null : path.join(outPath, `trailer-${i + 1}.mp4`), i, season, direct,
          candidateSeason: linkedSeason(clip),
        });
        if (trailer) downloaded.push({ ...trailer, subtitles: [] });
        if (direct && downloaded.length === 2) break;
      } catch (error) {
        nativeError = error;
      }
    }
  } catch (error) {
    nativeError = error;
  }
  if (downloaded.length) return downloaded;
  if (!titleName || !year) {
    if (nativeError) throw nativeError;
    return false;
  }

  const titleId = new URL(trailerPage).pathname.match(/^\/title\/(tt\d+)\/(?:videogallery\/?)?$/)?.[1];
  if (!titleId) return false;
  const nativeIds = new Set(videos.map((clip) => clip.id));
  titles ??= await matchingTitles(titleName, season).catch(() => []);
  const uniqueTitle = titles.length === 1 && titles[0].id === titleId && titles[0].y === Number(year);
  if (!uniqueTitle && nativeIds.size === 0) return false;
  const syndicated = await discoverPublishedTrailer({
    name: titleName, season, allowPromos: direct,
    accepts: (clip) => nativeIds.has(clip.id) || (uniqueTitle && (season != null ||
      (Number.isFinite(clip.year) && Math.abs(clip.year - Number(year)) <= 1))),
  });
  if (!syndicated) return false;

  const trailer = await downloadVideoPage({
    url: `https://www.imdb.com/video/${syndicated.id}/`,
    outPath: direct ? null : path.join(outPath, "trailer-1.mp4"), i: 0, season, verifiedCopy: syndicated, direct,
  });
  return trailer ? [{ ...trailer, subtitles: [] }] : false;
}

async function downloadVideoPage({ url, outPath, i, season, verifiedCopy, direct = false, candidateSeason }) {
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
  const taggedSeason = linkedSeason(video) ?? candidateSeason;
  if (video && season != null && (direct
    ? (taggedSeason != null ? taggedSeason !== season : !matchesPreviewSeason(`${title ?? ""} ${video.description?.value ?? ""}`, season))
    : !matchesSeason(title, season) && !matchesSeason(video.description?.value, season))) return false;
  const sources = (video?.playbackURLs ?? []).filter((source) =>
    (direct || source.videoMimeType !== "M3U8") && /^https:\/\//i.test(source.url ?? ""));
  const quality = (source) => Number.parseInt(source.displayName?.value, 10) || 0;
  const best = sources.sort((a, b) => quality(b) - quality(a))[0];
  if (best) {
    if (direct) return { title: title || `Trailer ${i + 1}`, url: best.url };
    try {
      await downloadFile({ url: best.url, path: outPath, timeout: 20_000 });
      return { title: title || `Trailer ${i + 1}`, path: outPath };
    } catch (error) {
      pageError = error;
    }
  }

  const clip = imdbVideoId(new URL(url));
  const partnerPage = imdbSyndicationPage(clip);
  const syndicated = verifiedCopy ?? (partnerPage ? await readPublishedTrailer(partnerPage, clip) : null);
  if (!syndicated) {
    if (pageError) throw pageError;
    return false;
  }
  if (season != null && !(direct ? matchesPreviewSeason(syndicated.title, season) : matchesSeason(syndicated.title, season))) return false;
  if (direct) return { title: syndicated.title, url: syndicated.url, format: "hls" };

  await new Promise((resolve, reject) => {
    ffmpeg(syndicated.url, { timeout: 75 })
      .inputOptions(["-rw_timeout", "12000000"])
      .outputOptions(["-map", "0:v:0", "-map", "0:a:0", "-c", "copy", "-t", "180", "-movflags", "+faststart"])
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
