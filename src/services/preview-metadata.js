export const promoWords = "trailers?|teasers?|promos?|previews?|sneak[ -]peeks?|first[ -]looks?";
const promo = new RegExp(`\\b(?:${promoWords})\\b`, "i");
export const promotionalLabel = (label) => promo.test(label ?? "");
const episode = new RegExp(`\\b(?:episodes?[\\s.#:–-]*\\d+|ep[\\s.#:–-]*\\d+|s\\s*\\d+\\s*e\\s*\\d+|\\d+\\s*x\\s*\\d+|(?:next|new|premiere)\\s+episode|episode\\s+(?:${promoWords})|(?:season|series|midseason)(?:\\s+\\d+)?[\\s:–-]+finale)\\b`, "i");
export const episodePreview = (label) => episode.test(label ?? "");

export function previewSeason(label, requested, { tagged, fallback = false } = {}) {
  if (episodePreview(label)) return null;
  const values = new Set(Array.from((label ?? "").matchAll(/\b(?:(?:season|series|temporada|saison|staffel)[\s:–-]*|s)0*(\d+)\b/gi),
    hit => Number(hit[1])));
  if (Number.isInteger(tagged) && tagged > 0) values.add(tagged);
  if (values.size !== 1) return null;
  const [season] = values;
  return season > 0 && (fallback ? season < requested : season === requested) ? season : null;
}
