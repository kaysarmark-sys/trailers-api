import path from "path";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { eq } from "drizzle-orm";
import { PROCESS_STATUS } from "./constants.js";
import processLog from "./utils/process-log.js";
import { log } from "./utils/log.js";
import { uploadFile } from "./upload-file.js";
import db from "./db/index.js";
import { subtitlesSchema, trailersSchema } from "./db/schema.js";
import ffmpeg from "./utils/ffmpeg.js";
import compareLang from "./utils/compre-lang.js";
import extractThumbnail from "./extract-thumbnail.js";

export default async function worker({
  name,
  year,
  processId,
  services,
  trailerPage,
  lang,
  fullAudioTracks,
  season,
}) {
  const outPath = await fs.promises.mkdtemp(path.join(tmpdir(), "trailers-"));
  try {
    await processLog({
      id: processId,
      status: PROCESS_STATUS.PROCESSING,
      description: "Process was started",
    });

    await processLog({
      id: processId,
      status: PROCESS_STATUS.FINDING_TRAILER_PAGE,
      description: `Looking for trailer on: ${services
        .map((service) => service.name)
        .join(", ")}`,
    });

    const servicesResults = [];
    const promises = [];
    for (const service of services) {
      promises.push(
        (async () => {
          const index =
            servicesResults.push({
              name: service.name,
              serviceResult: [],
              trailerPage: null,
            }) - 1;
          const servicePath = path.join(outPath, service.name);
          await fs.promises.mkdir(servicePath);
          const serviceTrailers = await service.func({
            name,
            year,
            outPath: servicePath,
            trailerPage,
            lang,
            fullAudioTracks,
            season,
            onTrailerFound: async (foundTrailerPage) => {
              await processLog({
                id: processId,
                status: PROCESS_STATUS.TRYING_TO_DOWNLOAD,
                description: `Trying to download the trailers from: ${service.name}`,
              });
              servicesResults[index].trailerPage = foundTrailerPage;
            },
          });

          for (let i = 0; i < serviceTrailers.length; i++) {
            const trailer = serviceTrailers[i];
            const langs = await getVideoLangs(trailer.path);
            serviceTrailers[i].langs = langs;
          }

          servicesResults[index].serviceResult = serviceTrailers;
        })()
      );
    }

    const promiseResults = await Promise.allSettled(promises);
    const errors = promiseResults
      .filter((result) => result.status === "rejected")
      .map((result) => result.reason);

    for (const error of errors) {
      log({
        type: "ERROR",
        message: `Failed to find the trailer on some service: ${error.message}`,
        level: "normal",
      });
    }

    const servicesResultsWithTrailers = servicesResults.filter(
      (serviceResult) =>
        serviceResult.trailerPage &&
        serviceResult.serviceResult.length &&
        serviceResult.serviceResult.every((t) => t.langs.length)
    );

    if (!servicesResultsWithTrailers.length && errors.length) throw errors[0];

    if (!servicesResultsWithTrailers.length) {
      await processLog({
        id: processId,
        status: PROCESS_STATUS.NO_TRAILERS,
        description:
          "Trailers not found. Try again with another title variation",
      });
      return;
    }

    const sortedServicesResults = servicesResultsWithTrailers.sort(
      (a, b) => b.serviceResult.length - a.serviceResult.length
    );
    const bestServiceResult = getBestServiceResult(
      sortedServicesResults,
      lang,
      processId
    );

    const trailers = bestServiceResult.serviceResult;

    if (!trailers || !trailers.length) {
      await processLog({
        id: processId,
        status: PROCESS_STATUS.NO_TRAILERS,
        description:
          "Trailers not found. Try again with another title variation",
      });
      return;
    }

    await processLog({
      id: processId,
      status: PROCESS_STATUS.FOUND_TRAILER,
      description: `Found the best trailer on ${bestServiceResult.serviceResult.name}`,
      trailerPage: bestServiceResult.trailerPage,
    });

    await processLog({
      id: processId,
      status: PROCESS_STATUS.SAVING,
      description: `Saving videos: ${trailers
        .map((trailer) => trailer.title)
        .join(", ")}`,
    });

    const assets = [];
    for (const [index, trailer] of trailers.entries()) {
      const prefix = `trailers/${processId}/${index}`;
      const thumbnailUrl = await extractThumbnail(trailer.path, outPath, `${prefix}/thumbnail.jpg`);
      const url = await uploadFile(trailer.path, `${prefix}/trailer${path.extname(trailer.path)}`);
      const subtitles = [];
      for (const [track, subtitle] of trailer.subtitles.entries()) {
        const subtitleUrl = await uploadFile(subtitle.path, `${prefix}/subtitle-${track}${path.extname(subtitle.path)}`);
        subtitles.push({ language: subtitle.language, url: subtitleUrl });
      }
      assets.push({ title: trailer.title, thumbnailUrl, url, subtitles });
    }

    await db.transaction(async (tx) => {
      await tx.delete(trailersSchema).where(eq(trailersSchema.processId, processId));
      for (const { subtitles, ...trailer } of assets) {
        const [created] = await tx.insert(trailersSchema).values({
          ...trailer, processId, updatedAt: new Date(),
        }).returning();
        if (subtitles.length) await tx.insert(subtitlesSchema).values(subtitles.map((track) => ({
          ...track, trailerId: created.id, updatedAt: new Date(),
        })));
      }
    });

    await processLog({
      id: processId,
      status: PROCESS_STATUS.DONE,
      description: "Process completed",
    });
  } finally {
    await fs.promises.rm(outPath, { recursive: true, force: true });
  }
}

async function getVideoLangs(videoPath) {
  return await new Promise((resolve, reject) => {
    ffmpeg.ffprobe(videoPath, (err, data) => {
      if (err) {
        reject(err);
      } else {
        const audios = data.streams.filter(
          (stream) => stream.codec_type === "audio"
        );
        resolve(audios.map((stream) => stream.tags?.language).filter((l) => l));
      }
    });
  });
}

function getBestServiceResult(servicesResults, lang, processId) {
  let best = servicesResults.find((serviceResult) =>
    serviceResult.serviceResult.every(
      (t) =>
        t.subtitles.find((sub) => compareLang(sub.language, lang)) &&
        t.langs.find((l) => compareLang(l, lang))
    )
  );

  if (!best) {
    best = servicesResults.find((serviceResult) =>
      serviceResult.serviceResult.every((t) =>
        t.langs.find((l) => compareLang(l, lang))
      )
    );
  }

  if (!best) {
    best = servicesResults.find((serviceResult) =>
      serviceResult.serviceResult.every((t) =>
        t.subtitles.find((sub) => compareLang(sub.language, lang))
      )
    );
  }

  if (!best) {
    best = servicesResults.find((serviceResult) =>
      serviceResult.serviceResult.find((t) =>
        t.langs.find((l) => compareLang(l, lang))
      )
    );
  }

  if (!best) {
    best = servicesResults.find((serviceResult) =>
      serviceResult.serviceResult.find((t) =>
        t.subtitles.find((sub) => compareLang(sub.language, lang))
      )
    );
  }

  if (!best) {
    best = servicesResults[0];
  }

  log({
    type: "INFO",
    message: `| ${processId} | best service: ${best.name}`,
  });

  return best;
}
