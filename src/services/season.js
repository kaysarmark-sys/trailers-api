export function matchesSeason(text, season) {
  return typeof text === "string" &&
    new RegExp(`\\b(?:(?:season|series|temporada|saison|staffel)[\\s:–-]*|s)0*${season}\\b`, "i").test(text);
}
