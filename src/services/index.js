export default function getServices() {
  return [
    {
      name: "APPLE_TV",
      friendlyName: "Apple TV",
      domain: "tv.apple.com",
      func: async (args) => (await import("./appleTv/index.js")).default(args),
    },
    {
      name: "PRIME_VIDEO",
      friendlyName: "Prime Video",
      domain: "primevideo.com",
      func: async (args) => (await import("./primeVideo/index.js")).default(args),
    },
    {
      name: "NETFLIX",
      friendlyName: "Netflix",
      domain: "netflix.com",
      func: async (args) => (await import("./netflix/index.js")).default(args),
    },
    {
      name: "IMDB",
      friendlyName: "IMDb",
      domain: "imdb.com",
      func: async (args) => (await import("./imdb/index.js")).default(args),
    },
  ];
}
