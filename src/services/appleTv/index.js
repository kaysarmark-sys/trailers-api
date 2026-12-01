import path from "node:path";
import { log } from "../../utils/log.js";
import normalizeText from "../../utils/normalizeText.js";
import google from "../../google.js";
import { load as loadCheerio } from "cheerio";
import downloadHls from "../../utils/download-hls.js";
import axios from "axios";
import { matchesSeason } from "../season.js";
import { episodePreview, previewSeason, promotionalLabel } from "../preview-metadata.js";

const episodeAsset = item => Boolean(item.episodeNumber != null || item.media?.episodeNumber != null ||
  /episode/i.test(item.segue?.destination?.targetType ?? "") || /[?&]targetType=Episode\b/i.test(item.segue?.url ?? ""));

function extractAppleTvTrailers($, unique) {
  const serializedDataStr = $("script#serialized-server-data").text();

  if (serializedDataStr) {
    try {
      const serializedData = JSON.parse(serializedDataStr);
      const currentPageData = serializedData?.data?.find((entry) => {
        return (
          entry?.intent?.id === unique ||
          entry?.data?.canonicalURL?.includes(unique)
        );
      })?.data;

      const trailers = currentPageData?.shelves
        ?.find((shelf) => shelf?.id?.startsWith("uts.col.Trailers"))
        ?.items?.map((item) => ({
          title: item.title,
          season: Number(item.seasonNumber || item.media?.seasonNumber) || undefined,
          hlsUrl: item.playables?.[0]?.assets?.hlsUrl,
          clipPage: item.segue?.url,
          episode: episodeAsset(item),
        }))
        .filter((item) => item.hlsUrl || item.clipPage);

      if (trailers?.length) {
        return trailers;
      }
    } catch {}
  }

  const legacyDataStr = $("script#shoebox-uts-api-cache").text();

  if (legacyDataStr) {
    try {
      const allData = JSON.parse(legacyDataStr);
      const data = allData[
        Object.keys(allData).find((key) => key.endsWith(`/${unique}`))
      ];

      const trailers = data?.canvas?.shelves
        ?.find((shelf) => shelf.id.startsWith("uts.col.Trailers"))
        ?.items?.map((item) => ({
          title: item.title,
          season: Number(item.seasonNumber || item.media?.seasonNumber) || undefined,
          hlsUrl: item.playables?.[0]?.assets?.hlsUrl,
          episode: episodeAsset(item),
        }))
        .filter((item) => item.hlsUrl);

      if (trailers?.length) {
        return trailers;
      }
    } catch {}
  }

  const ogVideoUrl = $('meta[property="og:video"]').attr("content");

  if (ogVideoUrl) {
    return [
      {
        title: "Trailer",
        hlsUrl: ogVideoUrl.replaceAll("&amp;", "&"),
      },
    ];
  }

  return [];
}

async function resolveClipManifest(clipPage) {
  if (!clipPage) return undefined;
  const url = new URL(clipPage);
  if (url.origin !== "https://tv.apple.com" || !/^\/[a-z]{2}\/clip\//.test(url.pathname)) return undefined;
  const id = url.pathname.split("/").filter(Boolean).pop();
  const { data } = await axios.get(url.href, { timeout: 10_000, maxRedirects: 0 });
  const $ = loadCheerio(data);
  const serialized = JSON.parse($("script#serialized-server-data").text());
  const clip = serialized.data?.find((entry) => entry.intent?.id === id)?.data?.clip;
  return clip?.playAction?.contentDescriptor?.items?.find((item) =>
    item.playable?.assets?.hlsUrl)?.playable.assets.hlsUrl;
}

export async function appleTvTrailerSources(trailerPage, season, allowPromos = false, fallback = false) {
  const pathname = new URL(trailerPage).pathname;
  if (allowPromos && /\/episode\//i.test(pathname)) return [];
  const unique = pathname.split("/").filter(Boolean).pop();
  const { data } = await axios.get(trailerPage, { timeout: 10_000 });
  const candidates = extractAppleTvTrailers(loadCheerio(data), unique).flatMap(clip => {
    if (!allowPromos) return season == null || (clip.season == null ? matchesSeason(clip.title, season) : clip.season === season) ? [clip] : [];
    if (clip.episode || episodePreview(clip.title)) return [];
    const matched = season == null ? null : previewSeason(clip.title, season, { tagged: clip.season, fallback });
    // A clip on the Trailers shelf can use a branded title such as "Welcome Back: Season 2".
    if (season != null && (matched == null || (!promotionalLabel(clip.title) && !clip.clipPage && clip.season == null))) return [];
    return [{ ...clip, season: matched }];
  });
  const sources = await Promise.allSettled(candidates.map(async ({ title, hlsUrl, clipPage, season: matched }) => ({
    title,
    hlsUrl: hlsUrl || await resolveClipManifest(clipPage),
    season: matched,
  })));
  return sources.flatMap((source) => source.status === "fulfilled" && source.value.hlsUrl ? [source.value] : []);
}

export default async function appleTv({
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
    message: `Apple TV | Starting...`,
  });

  try {
    if (!trailerPage) {
      if (!process.env.GOOGLE_SEARCH_API_KEY || !process.env.GOOGLE_SEARCH_ENGINE_ID) return false;
      log({
        type: "INFO",
        message: `Apple TV | Searching for Apple TV page on Google`,
      });

      const term = `${name} ${year} site:https://tv.apple.com`;
      const googleResults = await google(term);

      const program = googleResults.find((result) => {
        const hrefParts = result.link.split("/");
        const title = hrefParts[hrefParts.length - 2];

        const normalizedText = normalizeText(title);
        const normalizedName = normalizeText(name);

        return (
          normalizedText === normalizedName &&
          result.link.startsWith("https://tv.apple.com")
        );
      });

      trailerPage = program?.link;

      if (!trailerPage) {
        log({
          type: "ERROR",
          message: `Apple TV | Trailer not found.`,
        });
        return false;
      }

      const trailerPageUrlObj = new URL(trailerPage);
      const locate = (new Intl.Locale(lang).region || "us").toLowerCase();

      if (
        trailerPageUrlObj.pathname.startsWith("/show") ||
        trailerPageUrlObj.pathname.startsWith("/movie")
      ) {
        trailerPageUrlObj.pathname = `/${locate}${trailerPageUrlObj.pathname}`;
      } else {
        const noLocatePathname = trailerPageUrlObj.pathname
          .split("/")
          .filter((p) => p)
          .slice(1)
          .join("/");
        trailerPageUrlObj.pathname = `/${locate}/${noLocatePathname}`;
      }

      trailerPage = trailerPageUrlObj.toString();
    }

    if (onTrailerFound) {
      await onTrailerFound(trailerPage);
    }

    const trailers = await appleTvTrailerSources(trailerPage, season);

    if (!trailers.length) {
      log({
        type: "ERROR",
        message: `Apple TV | Trailer not found.`,
      });
      return false;
    }

    const downloadedVideos = [];
    for (let i = 0; i < trailers.length; i++) {
      const trailer = trailers[i];

      const resultVideoPath = path.join(outPath, `trailer-${i + 1}.mp4`);
      const downloaded = await downloadHls({
        url: trailer.hlsUrl,
        outPath: resultVideoPath,
        lang: fullAudioTracks ? undefined : lang,
      });

      downloadedVideos.push({
        title: trailer.title,
        path: downloaded.path,
        subtitles: downloaded.subtitles,
      });
    }

    return downloadedVideos;
  } catch (error) {
    log({
      type: "ERROR",
      message: `Apple TV | Something went wrong`,
      level: "important",
    });
    console.log(error);
    return false;
  }
}
