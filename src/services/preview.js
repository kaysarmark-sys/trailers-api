import axios from "axios";
import { load } from "cheerio";
import { appleTvTrailerSources } from "./appleTv/index.js";
import { imdbPreview } from "./imdb/preview.js";
import primeVideo from "./primeVideo/index.js";
import { episodePreview, previewSeason, promotionalLabel } from "./preview-metadata.js";

const knownPages = {
  APPLE_TV: {
    "way of the warrior kid|2026|": "https://tv.apple.com/us/movie/way-of-the-warrior-kid/umc.cmc.21vzhs44oeejdkoxenkcdmre0",
    "shetland|2013|11": "https://tv.apple.com/gb/show/shetland/umc.cmc.640kczx1lupm4nk9pnw7li3my",
  },
  NETFLIX: {
    "the mosquito bowl|2026|": "https://www.netflix.com/title/81661161",
    "the gospel of christmas|2026|": "https://www.netflix.com/title/82138246",
    "guarding stars|2026|": "https://www.netflix.com/title/81749470",
  },
  PRIME_VIDEO: {
    "the simpsons|1989|38": "https://www.primevideo.com/detail/0GGMJUPG42AOUMPK6SO8B85VTL",
    "clashing through the snow|2026|": "https://www.primevideo.com/detail/0TWROLY7CIQMYP2WBPM7XKZI6E",
    "madden|2026|": "https://www.primevideo.com/detail/0FN87WS3K5HE631QWEHLFTBS0J",
  },
  BROADCASTER: { "shetland|2013|11": "https://www.bbc.co.uk/programmes/p0plgpv2" },
};

const domains = {
  IMDB: ["www.imdb.com", "imdb.com"],
  APPLE_TV: ["tv.apple.com"],
  PRIME_VIDEO: ["www.primevideo.com", "primevideo.com"],
  NETFLIX: ["www.netflix.com", "netflix.com"],
  BROADCASTER: [],
};
const sourceClient = axios.create({ timeout: 6_000 });

export const isPreviewService = (service) => Object.hasOwn(domains, service);

function suppliedPage(service, page) {
  try {
    const url = new URL(page);
    if (url.protocol === "https:" && !url.username && !url.password && !url.port &&
        domains[service].includes(url.hostname)) return url.href;
  } catch {}
  return undefined;
}

const mediaHosts = [
  "media-imdb.com", "media-amazon.com", "video.media.yql.yahoo.com",
  "apple.com", "mzstatic.com", "nflxso.net", "nflxvideo.net", "aiv-cdn.net", "aiv-delivery.net",
  "bbci.co.uk", "bbc.co.uk", "bbc.com",
];

export function playablePreview(url, title, format, season) {
  try {
    const asset = new URL(url);
    if (asset.protocol !== "https:" || asset.username || asset.password || asset.port ||
        !mediaHosts.some(host => asset.hostname === host || asset.hostname.endsWith("." + host))) return null;
    const type = format ?? (asset.pathname.endsWith(".m3u8") ? "hls" :
      asset.pathname.endsWith(".mpd") ? "dash" : asset.pathname.endsWith(".mp4") ? "mp4" : null);
    return type ? { url: asset.href, title, format: type, ...(season != null && { season }) } : null;
  } catch { return null; }
}

async function metadataPreview(page, season, service, fallback) {
  const { data } = await sourceClient.get(page, { maxRedirects: 3, beforeRedirect: (redirect) => {
    if (redirect.protocol !== "https:" || !domains[service].includes(redirect.hostname)) throw new Error("Invalid preview redirect");
  } });
  const $ = load(data);
  const json = $('script[type="application/ld+json"]').toArray().flatMap((node) => {
    try {
      const decoded = JSON.parse($(node).text());
      return Array.isArray(decoded) ? decoded : [decoded, ...(decoded["@graph"] ?? [])];
    } catch { return []; }
  });
  const isEpisode = item => [item?.["@type"]].flat().includes("TVEpisode") ||
    item?.episodeNumber != null || item?.partOfEpisode != null;
  const clips = json.filter(item => !isEpisode(item)).flatMap(item =>
    item?.["@type"] === "VideoObject" ? [{ item }] :
      [item?.trailer].flat().filter(Boolean).map(video => ({
        item: video, declared: true, tagged: item["@type"] === "TVSeason" ? Number(item.seasonNumber) : null,
      })));
  return clips.flatMap(({ item, declared, tagged }) => {
    if (isEpisode(item) || episodePreview(item.name) || !(declared || promotionalLabel(item.name))) return [];
    const matched = season == null ? null : previewSeason(item.name, season, { tagged, fallback });
    const clip = season != null && matched == null ? null : playablePreview(item.contentUrl, item.name, undefined, matched);
    return clip ? [clip] : [];
  });
}

async function bbcPreview(page, season, fallback) {
  const { data } = await axios.get(page, { timeout: 5_000, maxRedirects: 0 });
  const $ = load(data);
  const title = $("title").text();
  const matched = season == null ? null : previewSeason(title, season, { fallback });
  if (!promotionalLabel(title) || episodePreview(title) || (season != null && matched == null) ||
      !data.includes('"embedRights":"allowed"')) return [];
  const version = data.match(/"versionPid":"(p[a-z0-9]{7})"/i)?.[1];
  if (!version) return [];
  const result = await axios.get(`https://open.live.bbc.co.uk/mediaselector/6/select/version/2.0/mediaset/pc/vpid/${version}/format/json`,
    { timeout: 5_000, maxRedirects: 0, validateStatus: status => status === 200 || status === 403 });
  if (result.status === 403) return [];
  return (result.data?.media ?? []).filter(asset => asset.kind === "video")
    .flatMap(asset => asset.connection ?? []).filter(connection => connection.transferFormat === "hls")
    .map(connection => playablePreview(connection.href, title, "hls", matched)).filter(Boolean);
}

export async function resolvePreview({ service, trailerPage, name, year, season, fallback = false }) {
  const prefix = (name ?? "").replace(/\s*\(\d{4}\)$/, "").trim().toLowerCase() + "|" + (year ?? "") + "|";
  const pages = knownPages[service] ?? {};
  const previousPage = previewServiceSeasonPages(pages, prefix, season).find(([number]) => number < season)?.[1];
  const page = (fallback && service === "BROADCASTER" ? previousPage : pages[prefix + (season ?? "")]) ??
    suppliedPage(service, trailerPage) ?? (fallback ? previousPage : undefined);
  let clips = [];
  if (service === "IMDB") {
    clips = await imdbPreview({ trailerPage: page, name, year, season, fallback });
  } else if (service === "APPLE_TV" && page) {
    clips = (await appleTvTrailerSources(page, season, true, fallback)).map(x => ({ ...x, url: x.hlsUrl, format: "hls" }));
  } else if (service === "NETFLIX" && page) {
    clips = await metadataPreview(page, season, service, fallback);
  } else if (service === "PRIME_VIDEO" && page) {
    clips = await metadataPreview(page, season, service, fallback).catch(() => []);
    if (clips.every(clip => fallback && clip.season < season - 1)) {
      const assets = (await primeVideo({ name, year, season, fallback, trailerPage: page, lang: "en-US", direct: true })) || [];
      clips.push(...assets);
    }
  } else if (service === "BROADCASTER" && page) {
    clips = await bbcPreview(page, season, fallback);
  }
  return clips.filter(x => season == null || (Number.isInteger(x.season) && x.season > 0 &&
    (fallback ? x.season < season : x.season === season)))
    .flatMap(x => {
      const clip = playablePreview(x.url, x.title, x.format, x.season);
      return clip ? [{ ...clip, ...(x.thumbnail && { thumbnail: x.thumbnail }) }] : [];
    })
    .sort((a, b) => (b.season ?? 0) - (a.season ?? 0) ||
      Number(/\btrailer\b/i.test(b.title)) - Number(/\btrailer\b/i.test(a.title))).slice(0, 3);
}

function previewServiceSeasonPages(pages, prefix, season) {
  if (!(season > 1)) return [];
  return Object.entries(pages).filter(([identity]) => identity.startsWith(prefix))
    .map(([identity, page]) => [Number(identity.slice(prefix.length)), page]).sort(([a], [b]) => b - a);
}
