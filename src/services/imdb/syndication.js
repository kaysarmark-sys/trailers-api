import axios from "axios";
import { load } from "cheerio";
import { imdbVideoId } from "./pages.js";
import { matchesSeason } from "../season.js";
import { episodePreview, previewSeason, promotionalLabel, promoWords } from "../preview-metadata.js";

const partner = axios.create({ timeout: 6_000, maxRedirects: 0, responseType: "text" });
const publisherFeed = "https://profiles.yahoo.com/brands/imdb/";
const videoPath = /^\/entertainment\/videos\/[a-z0-9-]+\.html$/i;
let recent;

const normalize = (text) => text.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");

export function matchesPublishedTrailer(label, name, season, allowPromos = false, fallback = false) {
  if (typeof label !== "string") return false;
  const parts = label.match(new RegExp(`^(.*?)\\s*(?::|\\||\\s[-–—])\\s*((?:official\\s+)?(?:${promoWords}|season|series)\\b.*)$`, "i"));
  if (!parts || normalize(parts[1]) !== normalize(name) || !(allowPromos ? promotionalLabel(parts[2]) : /\b(?:trailer|teaser)\b/i.test(parts[2]))) return false;
  return season != null ? (allowPromos ? previewSeason(parts[2], season, { fallback }) != null : matchesSeason(parts[2], season)) :
    !episodePreview(parts[2]) && !/\b(?:season|series)\s*\d+\b|\bs\d+\b/i.test(parts[2]);
}

function partnerVideoUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === "https://www.yahoo.com" && videoPath.test(url.pathname) ? url.origin + url.pathname : null;
  } catch {
    return null;
  }
}

async function feedLinks() {
  if (!recent || recent.expiresAt <= Date.now()) {
    const pending = partner.get(publisherFeed).then(({ data }) => {
      const $ = load(data);
      return $("a[href]").toArray().flatMap((element) => {
        const url = partnerVideoUrl($(element).attr("href"));
        return url ? [{ url, label: $(element).text().trim() }] : [];
      });
    });
    recent = { pending, expiresAt: Date.now() + 300_000 };
    pending.catch(() => { if (recent?.pending === pending) recent = undefined; });
  }
  return recent.pending;
}

async function indexedLinks(name, season, fallback) {
  const search = new URL("https://video.search.yahoo.com/search/video");
  search.searchParams.set("p", name + (season == null ? " Trailer IMDb Yahoo" :
    fallback ? " Season Trailer IMDb Yahoo" : ` Season ${season} IMDb Yahoo`));
  const { data } = await partner.get(search.href);
  const text = data.replace(/%3a/gi, ":").replace(/%2f/gi, "/").replaceAll("\\/", "/");
  const links = text.match(/https:\/\/www\.yahoo\.com\/entertainment\/videos\/[a-z0-9-]+\.html/gi) ?? [];
  return [...new Set(links)].slice(0, 4);
}

export async function discoverPublishedTrailer({ name, season, accepts, allowPromos, fallback }) {
  const listed = await feedLinks().catch(() => []);
  const recentMatches = listed.filter(({ label }) => matchesPublishedTrailer(label, name, season, allowPromos, fallback)).map(({ url }) => url);
  const checked = new Set();
  let best = null;
  for (const links of [recentMatches, null]) {
    const candidates = links ?? await indexedLinks(name, season, fallback).catch(() => []);
    for (const url of candidates) {
      if (checked.has(url)) continue;
      checked.add(url);
      const clip = await readPublishedTrailer(url).catch(() => null);
      if (!clip || !matchesPublishedTrailer(clip.title, name, season, allowPromos, fallback) || !accepts(clip)) continue;
      if (!fallback) return clip;
      const matched = previewSeason(clip.title, season, { fallback });
      if (matched === season - 1) return clip;
      if (!best || matched > best.season) best = { ...clip, season: matched };
    }
  }
  return best;
}

export async function readPublishedTrailer(url, expectedClip) {
  const page = partnerVideoUrl(url);
  if (!page) return null;
  const { data } = await partner.get(page);
  const $ = load(data);
  const canonical = $('link[rel="canonical"]').attr("href");
  const id = canonical ? imdbVideoId(new URL(canonical)) : null;
  if (!id || (expectedClip && id !== expectedClip)) return null;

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
  return { id, title: video.name, url: asset.href, year: Number(video.uploadDate?.slice(0, 4)) };
}
