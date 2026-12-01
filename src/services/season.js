export function matchesSeason(text, season) {
  return typeof text === "string" &&
    new RegExp(`\\b(?:season[\\s:–-]*|s)0*${season}\\b`, "i").test(text);
}
