import axios from "axios";
import { load } from "cheerio";
import { episodePreview, previewSeason, promotionalLabel, promoWords } from "../preview-metadata.js";
import { imdbVideoId } from "./pages.js";

const site = "https://www.imdb.com";
const client = axios.create({ timeout: 3_500, maxRedirects: 0, headers: { "User-Agent": "Mozilla/5.0" } });
const titleIdPattern = /^tt\d+$/;
const clipIdPattern = /^vi\d+$/;
// IMDb gallery entries that are absent from the title suggestion's featured clips.
const verifiedGalleryTrailers = [
  { titleId: "tt0096697", id: "vi3503606041", label: "Season 35 Trailer" },
  { titleId: "tt13875494", id: "vi4226468121", label: "Season 2 Trailer" },
  { titleId: "tt2396135", id: "vi3248145177", label: "Season 6 Trailer" },
  { titleId: "tt0364845", id: "vi1462811929", label: "Season 15 Trailer" },
  { titleId: "tt0203259", id: "vi2017379865", label: "Season 25 Trailer" },
  { titleId: "tt0098844", id: "vi1254213913", label: "Season 21 First Look" },
];
// Verified public video IDs retained when the gallery's featured list is unavailable.
const verifiedMovieBonus = [
  { titleId: "tt12003946", id: "vi2251998489", label: "A Look Inside (Featurette)" },
  { titleId: "tt15398776", id: "vi3282814745", label: "Behind the Scenes" },
  { titleId: "tt0399201", id: "vi3153330457", label: "Behind the Scenes" },
  { titleId: "tt1194173", id: "vi2984355097", label: "On the Set (Featurette)" },
];
const normalized = value => (value ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const titleTypes = season => season == null ? ["movie", "tvMovie", "short", "tvSpecial"] : ["tvSeries", "tvMiniSeries"];
const value = field => typeof field === "string" ? field : field?.value;
const ordinals = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth",
  "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth"];
const ordinal = new RegExp(`\\b(${ordinals.join("|")})[ -]+season\\b`, "gi");
const numbered = label => label.replace(ordinal, (_, word) => `Season ${ordinals.indexOf(word.toLowerCase()) + 1}`);
const promoDescription = new RegExp(`^(?:official\\s+)?(?:${promoWords})\\s+(?:for|from|of)\\b`, "i");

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

async function galleryPage(titleId, page) {
  const url = new URL(`/title/${titleId}/videogallery/`, site);
  if (page > 1) url.search = new URLSearchParams({ page, sort: "date", sortDir: "desc" });
  const { status, data } = await client.get(url.href, { timeout: 1_500 });
  if (status !== 200 || typeof data !== "string") return [];
  const $ = load(data);
  const state = $("script#__NEXT_DATA__").text();
  let categories = [];
  if (state) {
    try { categories = JSON.parse(state)?.props?.pageProps?.contentData?.categories ?? []; } catch {}
  }
  const structured = categories.flatMap(category => (category.section?.items ?? [])
    .map(({ video }) => video && { id: video.id, label: value(video.name), node: video }).filter(Boolean));
  const cards = $('a[data-testid^="videos-slate-card-title-"][href^="/video/"]').toArray().flatMap(element => {
    const link = $(element);
    const id = imdbVideoId(new URL(link.attr("href"), site));
    const title = link.find(".ipc-slate-card__title-text").text().trim();
    const type = title && link.attr("aria-label")?.split(title)[0].trim();
    return id && title ? [{ id, label: [type, title].filter(Boolean).join(" ") }] : [];
  });
  return [...structured, ...cards];
}

async function galleryClips(titleId, season, bonus = false) {
  const first = await galleryPage(titleId, 1);
  if ((!bonus && season == null) || new Set(first.map(clip => clip.id)).size < 50) return first;
  const pages = await Promise.allSettled([2, 3].map(page => galleryPage(titleId, page)));
  return first.concat(pages.flatMap(result => result.value ?? []));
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
  const title = numbered([value(video.name), ...labels].filter(Boolean).join(" "));
  const description = numbered(value(video.description) ?? "");
  return previewSeason(title, requested, { fallback }) ??
    (!seasonMention.test(title) ? previewSeason(description, requested, { fallback }) : null);
}

const seasonMention = /\b(?:(?:season|series|temporada|saison|staffel)[\s:–-]*|s)\d+\b/i;
const clipLabel = /\bclips?\b/i;
const bonusLabel = /\b(?:behind[ -]+(?:the[ -]+)?scenes|interviews?|featurettes?|making[ -]+of|cast[ -]+(?:conversation|discussion|interview)|on[ -]+(?:the[ -]+)?set|bts)\b/i;
const isBonus = labels => labels.some(label => bonusLabel.test(label));
const nodeKind = node => node.contentType?.id?.replace(/[_.-]/g, " ") ?? "";
function thumbnail(video, candidates) {
  for (const image of [video.thumbnail, video.image, ...candidates.map(node => node.thumbnail)]) {
    try {
      const url = new URL(image?.url ?? image?.imageUrl ?? image);
      if (url.protocol === "https:" && !url.username && !url.password && !url.port &&
          ["m.media-amazon.com", "ia.media-imdb.com", "s.media-imdb.com"].includes(url.hostname)) return url.href;
    } catch {}
  }
  return undefined;
}

async function resolveClip(candidate, titleId, season, fallback, unscoped, bonus = false) {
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
    if (!titleTypes(unscoped ? 1 : season).includes(title?.qid)) return null;
  }
  const title = value(video.name);
  const kinds = [...candidate.nodes.map(nodeKind), nodeKind(video)];
  const labels = [title, ...candidate.labels, ...kinds].filter(Boolean);
  const description = value(video.description) ?? "";
  const promotional = labels.some(promotionalLabel) || promoDescription.test(description);
  const durationSeconds = video.runtime?.value;
  if (bonus) {
    if (!isBonus(labels) && !(isBonus([description]) && !promotional)) return null;
  } else if (unscoped) {
    const context = [...labels, description].join(" ");
    if (seasonMention.test(numbered(context)) || episodePreview(context) ||
        !Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > 120 ||
        !(promotional || labels.some(label => clipLabel.test(label)))) return null;
  } else if (!promotional) return null;
  const matched = unscoped ? null : seasonMatch(video, candidate.labels, season, fallback);
  if (!unscoped && season != null && matched == null) return null;
  const sources = (video.playbackURLs ?? []).flatMap(source => {
    try {
      const url = new URL(source.url);
      if (url.protocol !== "https:" || url.hostname !== "imdb-video.media-imdb.com" || url.username || url.password || url.port) return [];
      const format = source.videoMimeType === "M3U8" ? "hls" : source.videoMimeType === "MP4" ? "mp4" : null;
      return format ? [{ url: url.href, format, quality: Number.parseInt(value(source.displayName), 10) || 0 }] : [];
    } catch { return []; }
  });
  const preferred = sources.find(source => source.format === "hls") ?? sources.sort((a, b) => b.quality - a.quality)[0];
  return preferred ? { url: preferred.url, format: preferred.format, title, season: matched,
    thumbnail: thumbnail(video, candidate.nodes), ...(bonus && { kind: "bonus" }),
    ...(unscoped && { durationSeconds }) } : null;
}

// The existing programmable search integration can discover IMDb video pages
// omitted from a title gallery; resolveClip still verifies exact title and bonus type.
async function indexedBonus(name, year) {
  if (!name || !process.env.GOOGLE_SEARCH_API_KEY || !process.env.GOOGLE_SEARCH_ENGINE_ID) return [];
  const { data } = await client.get("https://customsearch.googleapis.com/customsearch/v1", {
    params: {
      key: process.env.GOOGLE_SEARCH_API_KEY, cx: process.env.GOOGLE_SEARCH_ENGINE_ID,
      q: `site:imdb.com/video/ "${name}" ${year ?? ""} (interview OR featurette OR "behind the scenes")`,
      num: 10,
    }, timeout: 3_000,
  });
  return (data?.items ?? []).flatMap(item => {
    try {
      const id = imdbVideoId(new URL(item.link));
      return id ? [{ id, label: item.title }] : [];
    } catch { return []; }
  });
}

export async function imdbPreview({ trailerPage, name, year, season, fallback = false, unscoped = false, bonus = false }) {
  const url = trailerPage ? new URL(trailerPage) : null;
  const direct = url && imdbVideoId(url);
  if (direct) {
    const verified = verifiedGalleryTrailers.find(clip => clip.id === direct);
    if (verified && season == null) return [];
    const clip = await resolveClip({ id: direct, labels: verified ? [verified.label] : [], nodes: [] },
      verified?.titleId, season, fallback, unscoped, bonus);
    return clip ? [clip] : [];
  }
  const suppliedId = url?.pathname.match(/^\/title\/(tt\d+)(?:\/videogallery)?\/?$/)?.[1];
  const titleSeason = unscoped ? 1 : season;
  const titleId = suppliedId ?? await findTitleId(name, year, titleSeason);
  if (!titleId) return [];
  const [lookup, gallery, indexed] = await Promise.allSettled([
    suggestions(titleId),
    galleryClips(titleId, titleSeason, bonus),
    bonus ? indexedBonus(name, year) : Promise.resolve([]),
  ]);
  const title = lookup.value?.find(item => item.id === titleId);
  if (title?.qid && !titleTypes(titleSeason).includes(title.qid)) return [];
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
  for (const { id, label, node } of gallery.value ?? []) add(id, label, node);
  if (bonus) {
    for (const clip of verifiedMovieBonus) if (clip.titleId === titleId) add(clip.id, clip.label);
    for (const { id, label } of indexed.value ?? []) add(id, label);
  }
  const rank = ({ labels, nodes }) => {
    const label = numbered(labels.join(" "));
    if (bonus) return Number(isBonus([...labels, ...nodes.map(nodeKind)]));
    const match = season == null ? 0 : previewSeason(label, season, { fallback }) ?? 0;
    return match * 10 + Number(promotionalLabel(label) || nodes.some(node => promotionalLabel(node.contentType?.id?.replace(/[_.]/g, " "))));
  };
  const ordered = [...candidates.values()].filter(({ labels, nodes }) => {
    if (labels.some(episodePreview) || nodes.some(isEpisode)) return false;
    const label = numbered(labels.join(" "));
    if (bonus) return isBonus([...labels, ...nodes.map(nodeKind)]) || !promotionalLabel(label);
    if (unscoped) return !seasonMention.test(label);
    return season == null || !seasonMention.test(label) || previewSeason(label, season, { fallback }) != null;
  }).sort((a, b) => rank(b) - rank(a)).slice(0, bonus ? 16 : 12);
  const clips = [];
  for (let index = 0; index < ordered.length; index += 4) {
    const batch = await Promise.allSettled(ordered.slice(index, index + 4)
      .map(clip => resolveClip(clip, titleId, season, fallback, unscoped, bonus)));
    clips.push(...batch.flatMap(result => result.value ? [result.value] : []));
    const nearest = fallback ? season - 1 : season;
    if (bonus ? clips.length >= 3 : unscoped ? clips.length : clips.some(clip => clip.season === (nearest ?? null))) break;
  }
  if (bonus) return clips.slice(0, 6);
  return clips.sort((a, b) => (b.season ?? 0) - (a.season ?? 0) ||
    Number(/\btrailer\b/i.test(b.title)) - Number(/\btrailer\b/i.test(a.title)));
}
