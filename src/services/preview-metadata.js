import { matchesSeason } from "./season.js";

export const promoWords = "trailers?|teasers?|promos?|previews?|sneak[ -]peeks?|first[ -]looks?";
const promo = new RegExp(`\\b(?:${promoWords})\\b`, "i");
export const promotionalLabel = (label) => promo.test(label ?? "");

export function matchesPreviewSeason(label, season) {
  if (season == null) return true;
  if (matchesSeason(label, season)) return true;
  return season === 1 && !/\b(?:(?:season|series|temporada|saison|staffel)[\s:–-]*|s)\d+/i.test(label ?? "");
}
