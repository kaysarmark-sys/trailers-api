import axios from "axios";
import { load } from "cheerio";
import { episodePreview, previewSeason, promotionalLabel } from "../preview-metadata.js";
import { imdbVideoId } from "./pages.js";

const site = "https://www.imdb.com";
const client = axios.create({ timeout: 3_500, maxRedirects: 0, headers: { "User-Agent": "Mozilla/5.0" } });
const titleIdPattern = /^tt\d+$/;
const clipIdPattern = /^vi\d+$/;
// IMDb's gallery labels this a Trailer, while its embed only supplies the season title.
const verifiedGalleryTrailers = [
  { titleId: "tt0096697", id: "vi3503606041", label: "Season 35 Trailer" },
];
const normalized = value => (value ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const titleTypes = season => season == null ? ["movie", "tvMovie", "short", "tvSpecial"] : ["tvSeries", "tvMiniSeries"];
const value = field => typeof field === "string" ? field : field?.value;

const suggestions = async query => {
  const { data } = await client.get(`https://v3.sg.media-imdb.com/suggestion/x/${encodeURIComponent(query)}.json`,
    { params: { includeVideos: 1 } });
  return Array.isArray(data?.d) ? data.d : [];
};

async function pageProps(url) {
  const { status, data } = await client.get(url);
  if (status !== 200 || typeof data !== "string") return null;
  const state = load(data)("script#__NEXT_DATA__").text();
  return state ? JSON.parse(state)?.props?.pageProps : null;
}

async function findTitleId(name, year, season) {
  const query = name?.replace(/\s*\(\d{4}\)$/, "").trim().toLowerCase();
  const label = normalized(query);
  if (!label) return null;
  const results = await suggestions(query);
  const matches = results.filter(item => titleIdPattern.test(item.id) && titleTypes(season).includes(item.qid) &&
    normalized(item.l) === label && (!year || item.y === year));
  const features = matches.filter(item => item.qid === "movie" || item.qid === "tvMovie");
  const preferred = features.length ? features : matches;
  return preferred.length === 1 ? preferred[0].id : null;
}

function isEpisode(video) {
  return Boolean(video?.primaryTitle?.series?.displayableEpisodeNumber || video?.primaryTitle?.series?.series ||
    video?.primaryTitle?.titleType?.id?.toLowerCase() === "tvepisode" ||
    episodePreview(value(video?.name)));
}

function seasonMatch(video, labels, requested, fallback) {
  if (requested == null) return null;
  const title = [value(video.name), ...labels].filter(Boolean).join(" ");
  const description = value(video.description) ?? "";
  return previewSeason(title, requested, { fallback }) ??
    (!seasonMention.test(title) ? previewSeason(description, requested, { fallback }) : null);
}

const seasonMention = /\b(?:(?:season|series|temporada|saison|staffel)[\s:–-]*|s)\d+\b/i;

async function resolveClip(candidate, titleId, season, fallback) {
  const path = `/video/embed/${candidate.id}/`;
  const embedded = await pageProps(site + path).catch(() => null);
  const video = embedded?.videoEmbedPlaybackData ??
    (await pageProps(`${site}/video/${candidate.id}/`).catch(() => null))?.videoPlaybackData?.video;
  if (!video || video.id !== candidate.id || isEpisode(video) ||
      candidate.nodes.some(isEpisode) || candidate.labels.some(episodePreview)) return null;
  const primary = video.primaryTitle?.id;
  if (!titleIdPattern.test(primary) || (titleId && primary !== titleId)) return null;
  if (!titleId) {
    const title = (await suggestions(primary)).find(item => item.id === primary);
    if (!titleTypes(season).includes(title?.qid)) return null;
  }
  const title = value(video.name);
  const kinds = candidate.nodes.map(node => node.contentType?.id?.replace(/[_.]/g, " "));
  const labels = [title, ...candidate.labels, ...kinds].filter(Boolean);
  if (!labels.some(promotionalLabel)) return null;
  const matched = seasonMatch(video, candidate.labels, season, fallback);
  if (season != null && matched == null) return null;
  const sources = (video.playbackURLs ?? []).flatMap(source => {
    try {
      const url = new URL(source.url);
      if (url.protocol !== "https:" || url.hostname !== "imdb-video.media-imdb.com" || url.username || url.password || url.port) return [];
      const format = source.videoMimeType === "M3U8" ? "hls" : source.videoMimeType === "MP4" ? "mp4" : null;
      return format ? [{ url: url.href, format, quality: Number.parseInt(value(source.displayName), 10) || 0 }] : [];
    } catch { return []; }
  });
  const preferred = sources.find(source => source.format === "hls") ?? sources.sort((a, b) => b.quality - a.quality)[0];
  return preferred ? { url: preferred.url, format: preferred.format, title, season: matched } : null;
}

export async function imdbPreview({ trailerPage, name, year, season, fallback = false }) {
  const url = trailerPage ? new URL(trailerPage) : null;
  const direct = url && imdbVideoId(url);
  if (direct) {
    const verified = verifiedGalleryTrailers.find(clip => clip.id === direct);
    if (verified && season == null) return [];
    const clip = await resolveClip({ id: direct, labels: verified ? [verified.label] : [], nodes: [] },
      verified?.titleId, season, fallback);
    return clip ? [clip] : [];
  }
  const suppliedId = url?.pathname.match(/^\/title\/(tt\d+)(?:\/videogallery)?\/?$/)?.[1];
  const titleId = suppliedId ?? await findTitleId(name, year, season);
  if (!titleId) return [];
  const [lookup, gallery] = await Promise.allSettled([
    suggestions(titleId),
    pageProps(`${site}/title/${titleId}/videogallery/`),
  ]);
  const title = lookup.value?.find(item => item.id === titleId);
  if (title?.qid && !titleTypes(season).includes(title.qid)) return [];
  const candidates = new Map();
  function add(id, label, node) {
    if (!clipIdPattern.test(id)) return;
    const candidate = candidates.get(id) ?? { id, labels: [], nodes: [] };
    if (label) candidate.labels.push(label);
    if (node) candidate.nodes.push(node);
    candidates.set(id, candidate);
  }
  for (const clip of title?.v ?? []) add(clip.id, clip.l);
  for (const clip of verifiedGalleryTrailers) {
    if (clip.titleId === titleId) add(clip.id, clip.label);
  }
  for (const category of gallery.value?.contentData?.categories ?? []) {
    for (const { video } of category.section?.items ?? []) {
      if (video && !isEpisode(video)) add(video.id, value(video.name), video);
    }
  }
  const rank = ({ labels, nodes }) => {
    const label = labels.join(" ");
    const match = season == null ? 0 : previewSeason(label, season, { fallback }) ?? 0;
    return match * 10 + Number(promotionalLabel(label) || nodes.some(node => promotionalLabel(node.contentType?.id?.replace(/[_.]/g, " "))));
  };
  const ordered = [...candidates.values()].sort((a, b) => rank(b) - rank(a)).slice(0, 12);
  const clips = [];
  for (let index = 0; index < ordered.length; index += 4) {
    const batch = await Promise.allSettled(ordered.slice(index, index + 4).map(clip => resolveClip(clip, titleId, season, fallback)));
    clips.push(...batch.flatMap(result => result.value ? [result.value] : []));
    const nearest = fallback ? season - 1 : season;
    if (clips.some(clip => clip.season === (nearest ?? null))) break;
  }
  return clips.sort((a, b) => (b.season ?? 0) - (a.season ?? 0) ||
    Number(/\btrailer\b/i.test(b.title)) - Number(/\btrailer\b/i.test(a.title)));
}
