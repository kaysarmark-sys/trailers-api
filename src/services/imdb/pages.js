const gildedAgeSeasonFour = "vi1945422361";

export function imdbVideoId(url) {
  if (url.protocol !== "https:" || !["imdb.com", "www.imdb.com"].includes(url.hostname)) return null;
  return url.pathname.match(/^\/video\/(?:imdb\/|embed\/)?(vi\d+)(?:\/imdb\/embed)?\/?$/)?.[1] ?? null;
}

export function canonicalImdbVideoPage(page, season) {
  const url = new URL(page);
  const knownClip = season === 4 && /^\/title\/tt4406178\/videogallery\/?$/.test(url.pathname)
    ? gildedAgeSeasonFour : null;
  const clip = imdbVideoId(url) ?? knownClip;
  return clip ? `https://www.imdb.com/video/${clip}/` : null;
}

export function imdbSyndicationPage(clip) {
  return clip === gildedAgeSeasonFour
    ? "https://www.yahoo.com/entertainment/videos/gilded-age-trailer-season-4-163040813.html"
    : null;
}
