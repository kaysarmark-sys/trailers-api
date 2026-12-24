import "dotenv/config.js";
import express from "express";
import cors from "cors";
import getServices from "./services/index.js";
import { timingSafeEqual } from "node:crypto";
import { PROCESS_STATUS } from "./constants.js";
import findProcess from "./db/find-process.js";
import swaggerUi from "swagger-ui-express";
import specs from "./swagger.js";
import db, { ensureDatabase } from "./db/index.js";
import { processSchema, trailersSchema } from "./db/schema.js";
import { enqueueProcess } from "./queue.js";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { canonicalImdbVideoPage } from "./services/imdb/pages.js";
import { isPreviewService, resolvePreview } from "./services/preview.js";
import { imdbPreview } from "./services/imdb/preview.js";

const app = express();
app.use(express.json({ limit: "16kb" }));
app.use(cors("*"));
app.get("/health", async (_req, res) => {
  const configured = Boolean(process.env.TRAILER_API_KEY && process.env.BLOB_READ_WRITE_TOKEN);
  if (!configured || !db) return res.status(503).json({ status: "not_configured" });
  try {
    await ensureDatabase();
    await db.execute(sql`SELECT 1`);
    return res.json({ status: "ok" });
  } catch (error) {
    console.error("Health check failed", error.code ?? error.name);
    return res.status(503).json({ status: "database_unavailable" });
  }
});
app.get("/docs", (_req, res) => {
  res.type("html").send(swaggerUi.generateHTML(specs).replace(/(href|src)="\.\//g, '$1="/docs/'));
});
app.use("/docs", swaggerUi.serveFiles(specs));

app.use(["/process", "/trailers/feed", "/trailers/preview"], (req, res, next) => {
  const key = process.env.TRAILER_API_KEY;
  if (!key) return res.status(503).json({ message: "Trailer API is not configured" });
  const expected = Buffer.from(`Bearer ${key}`);
  const actual = Buffer.from(req.headers.authorization ?? "");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return res.status(401).json({ message: "Authorization required" });
  }
  return next();
});
app.use(["/process", "/trailers/feed"], (_req, _res, next) => Promise.resolve().then(ensureDatabase).then(() => next(), next));

const route = (handler) => (req, res, next) => Promise.resolve(handler(req, res)).catch(next);

app.post("/trailers/preview", route(async (req, res) => {
  const { service, trailerPage, season, name, year, fallback = false, unscoped = false, bonus = false } = req.body ?? {};
  if (typeof service !== "string" || !isPreviewService(service) ||
      (season != null && (!Number.isInteger(season) || season < 1 || season > 999)) ||
      (name != null && (typeof name !== "string" || name.length > 250)) ||
      (year != null && (!Number.isInteger(year) || year < 1888 || year > 2100)) ||
      (trailerPage != null && typeof trailerPage !== "string") ||
      typeof fallback !== "boolean" || (fallback && !(season > 1)) ||
      typeof unscoped !== "boolean" || (unscoped && fallback) ||
      typeof bonus !== "boolean" || (bonus && (season != null || fallback || unscoped || service !== "IMDB"))) return res.status(400).json({ message: "Invalid preview request" });
  res.set("Cache-Control", "no-store");
  if (service !== "IMDB") return res.json({ season: season ?? null, clips: [] });
  try {
    let page;
    if ((unscoped || bonus) && trailerPage) {
      const url = new URL(trailerPage);
      if (url.protocol === "https:" && ["www.imdb.com", "imdb.com"].includes(url.hostname) &&
          !url.username && !url.password && !url.port) page = url.href;
    }
    const clips = unscoped || bonus
      ? (await imdbPreview({ trailerPage: page, season, name, year, unscoped, bonus })).slice(0, bonus ? 6 : 3)
      : await resolvePreview({ service, trailerPage, season, name, year, fallback });
    return res.json({ season: season ?? null, clips });
  } catch (error) {
    console.warn("Preview source unavailable", service, error.response?.status ?? error.code ?? error.name);
    return res.json({ season: season ?? null, clips: [] });
  }
}));
function validCallback(callbackUrl) {
  return callbackUrl == null || (typeof callbackUrl === "string" && callbackUrl.startsWith("https://")
    && callbackUrl === process.env.TRAILER_CALLBACK_URL);
}

async function submitProcess(res, process) {
  try {
    await enqueueProcess(process.id);
  } catch (error) {
    console.error("Queue publication deferred for", process.id, error.code ?? error.name);
  }
  return res.status(201).json({ processId: process.id });
}

/**
 * @swagger
 * /process:
 *   post:
 *     summary: Request the download of a trailer
 *     tags: [Process]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               serviceName:
 *                 type: string
 *                 description: The name of the service (You can get it from the list of services)
 *                 example: ALL
 *               lang:
 *                 type: string
 *                 description: The language of the trailer
 *                 example: en-US
 *               fullAudioTracks:
 *                 type: boolean
 *                 description: If you want to create a multi-audio video trailer with all the available audio tracks
 *                 example: true
 *               name:
 *                 type: string
 *                 description: The name of the movie or tv show
 *                 example: The Batman
 *               year:
 *                 type: number
 *                 description: The release year of the movie or tv show
 *                 example: 2022
 *               season:
 *                 type: integer
 *                 minimum: 1
 *                 description: Require an explicitly matching season trailer.
 *               callbackUrl:
 *                 type: string
 *                 description: If you provide this url, every time the process status changes, the callback url will receive a POST request with all the process information
 *                 example: http://example.com
 *                 required: false
 *     responses:
 *       201:
 *         description: The process was added to the queue
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 processId:
 *                   type: string
 *       400:
 *         description: Invalid parameters
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *       404:
 *         description: serviceName not found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                 availableServices:
 *                   type: array
 *                   items:
 *                     type: string
 */
app.post("/process", route(async (req, res) => {
  let { serviceName, name, year, lang, callbackUrl, fullAudioTracks, season } =
    req.body ?? {};

  try {
    year = Number(year);
    if (typeof name !== "string" || !name.trim() || name.length > 250 || !Number.isInteger(year) || year < 1888 || year > 2100 || !validCallback(callbackUrl) ||
        (season != null && (!Number.isInteger(season) || season < 1 || season > 999))) {
      return res.status(400).json({
        message: "Invalid name, year, or callback URL",
      });
    }

    if (!lang) {
      lang = "en-US";
    }

    if (!serviceName) {
      serviceName = "ALL";
    }

    let services = getServices();

    if (serviceName !== "ALL") {
      services = services.filter((service) => service.name === serviceName);
    }

    if (!services.length) {
      return res.status(404).json({
        message: `Service not found: ${serviceName}`,
        availableServices: getServices().map((service) => service.name),
      });
    }

    const [process, created] = await db.transaction(async (tx) => {
      if (season != null && !callbackUrl && !fullAudioTracks) {
        const key = JSON.stringify([serviceName, name, year, season, lang]);
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
        const [existing] = await tx.select().from(processSchema).where(and(
          eq(processSchema.serviceName, serviceName), eq(processSchema.name, name), eq(processSchema.year, year),
          eq(processSchema.season, season), eq(processSchema.lang, lang), eq(processSchema.fullAudioTracks, 0),
          isNull(processSchema.callbackUrl),
          sql`(${processSchema.status} = ${PROCESS_STATUS.DONE} OR ${processSchema.updatedAt} > now() - interval '1 hour')`,
        )).orderBy(sql`(${processSchema.status} = ${PROCESS_STATUS.DONE}) DESC`, desc(processSchema.updatedAt)).limit(1);
        if (existing) return [existing, false];
      }
      const [job] = await tx.insert(processSchema).values({
        status: PROCESS_STATUS.PENDING,
        serviceName,
        statusDetails: "Process was created and is in queue",
        services: services.map((service) => service.name).join("|"),
        callbackUrl,
        name,
        year,
        season,
        lang,
        isCompleted: 0,
        fullAudioTracks: fullAudioTracks ? 1 : 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      }).returning();
      return [job, true];
    });
    if (created) return submitProcess(res, process);
    return res.status(200).json({ processId: process.id });
  } catch (error) {
    console.error("Failed to add to queue", error.code ?? error.name);
    return res.status(500).json({ message: "Failed to add to queue" });
  }
}));

/**
 * @swagger
 * /process/by-trailer-page:
 *   post:
 *     summary: Request the download of a trailer using the trailer page
 *     tags: [Process]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               trailerPage:
 *                 type: string
 *                 description: The trailer page
 *                 example: https://www.netflix.com/title/81223025
 *                 required: true
 *               season:
 *                 type: integer
 *                 minimum: 1
 *                 description: Require a trailer explicitly matching this season.
 *               lang:
 *                 type: string
 *                 description: The language of the trailer
 *                 example: en-US
 *               fullAudioTracks:
 *                 type: boolean
 *                 description: If you want to create a multi-audio video trailer with all the available audio tracks
 *                 example: true
 *               callbackUrl:
 *                 type: string
 *                 description: If you provide this url, every time the process status changes, the callback url will receive a POST request with all the process information
 *                 example: http://example.com
 *                 required: false
 *     responses:
 *       200:
 *         description: An existing process was reused.
 *       201:
 *         description: The process was added to the queue
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 processId:
 *                   type: string
 *       400:
 *         description: Invalid parameters
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *       404:
 *         description: Can't find the service for the trailer page
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                 availableDomains:
 *                   type: array
 *                   items:
 *                     type: string
 */
app.post("/process/by-trailer-page", route(async (req, res) => {
  let { trailerPage, lang, callbackUrl, fullAudioTracks, season, name, year } = req.body ?? {};

  if (!lang) {
    lang = "en-US";
  }

  let url;
  try {
    url = new URL(trailerPage);
  } catch {
    return res.status(400).json({ message: "Invalid trailer page URL" });
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port || !validCallback(callbackUrl) ||
      (season != null && (!Number.isInteger(season) || season < 1 || season > 999))) {
    return res.status(400).json({ message: "Invalid trailer page or callback URL" });
  }

  const service = getServices().find(({ domain }) =>
    url.hostname === domain || url.hostname === `www.${domain}`
  );

  if (!service) {
    return res.status(404).json({
      message: `Can't find the service for the trailer page: ${trailerPage}`,
      availableDomains: getServices().map((service) => service.domain),
    });
  }

  const imdbTitle = service.name === "IMDB" && typeof name === "string" && name.trim() && name.length <= 250 &&
    Number.isInteger(year) && year >= 1888 && year <= 2100;

  const appleId = service.name === "APPLE_TV" ? url.pathname.split("/").filter(Boolean).at(-1) : null;
  const appleCatalogId = appleId?.match(/^umc\.cmc\.[a-z0-9]{22,25}$/)?.[0];
  const page = (service.name === "IMDB" ? canonicalImdbVideoPage(url.href, season) : null) ?? url.href;
  const [process, created] = await db.transaction(async (tx) => {
    if (!callbackUrl && !fullAudioTracks) {
      const key = JSON.stringify([service.name, appleCatalogId ?? page, season ?? null, lang]);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
      const identity = appleCatalogId
        ? sql`split_part(split_part(${processSchema.trailerPage}, '?', 1), '#', 1) LIKE ${"%/" + appleCatalogId}`
        : eq(processSchema.trailerPage, page);
      const [existing] = await tx.select().from(processSchema).where(and(
        eq(processSchema.serviceName, service.name), identity,
        season == null ? isNull(processSchema.season) : eq(processSchema.season, season),
        eq(processSchema.lang, lang), eq(processSchema.fullAudioTracks, 0), isNull(processSchema.callbackUrl),
        sql`(${processSchema.status} = ${PROCESS_STATUS.DONE} OR
             (${imdbTitle ? sql`${processSchema.name} = ${name.trim()} AND ${processSchema.year} = ${year}` : sql`true`}
             AND ${processSchema.updatedAt} > now() - ${imdbTitle ? sql`interval '15 minutes'` : sql`interval '6 hours'`}))`,
      )).orderBy(sql`(${processSchema.status} = ${PROCESS_STATUS.DONE}) DESC`, desc(processSchema.updatedAt)).limit(1);
      if (existing) return [existing, false];
    }

    const [job] = await tx.insert(processSchema).values({
      status: PROCESS_STATUS.PENDING,
      serviceName: service.name,
      statusDetails: "Process was created and is in queue",
      services: service.name,
      callbackUrl,
      lang,
      trailerPage: page,
      name: imdbTitle ? name.trim() : null,
      year: imdbTitle ? year : null,
      season,
      fullAudioTracks: fullAudioTracks ? 1 : 0,
      updatedAt: new Date(),
    }).returning();
    return [job, true];
  });

  if (created) return submitProcess(res, process);
  return res.status(200).json({ processId: process.id });
}));

/**
 * @swagger
 * /process/{processId}:
 *   get:
 *     summary: Get the status of a process
 *     tags: [Process]
 *     parameters:
 *       - name: processId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: The process was found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 id:
 *                   type: string
 *                 status:
 *                   type: string
 *                 statusDetails:
 *                   type: string
 *                 isCompleted:
 *                   type: number
 *                 serviceName:
 *                   type: string
 *                 services:
 *                   type: string
 *                 name:
 *                   type: string
 *                 lang:
 *                   type: string
 *                 year:
 *                   type: number
 *                 trailerPage:
 *                   type: string
 *                 callbackUrl:
 *                   type: string
 *                 callbackError:
 *                   type: string
 *                 createdAt:
 *                   type: string
 *                 updatedAt:
 *                   type: string
 *                 trailers:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       id:
 *                         type: string
 *                       url:
 *                         type: string
 *                       thumbnailUrl:
 *                         type: string
 *                       title:
 *                         type: string
 *                       processId:
 *                         type: string
 *                       createdAt:
 *                         type: string
 *                       updatedAt:
 *                         type: string
 *                       subtitles:
 *                         type: array
 *                         items:
 *                           type: object
 *                           properties:
 *                             id:
 *                               type: string
 *                             language:
 *                               type: string
 *                             trailerId:
 *                               type: string
 *                             url:
 *                               type: string
 *                             createdAt:
 *                               type: string
 *                             updatedAt:
 *                               type: string
 *       404:
 *         description: The process was not found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 */
app.get("/process/:processId", route(async (req, res) => {
  const { processId } = req.params;
  const process = await findProcess(processId);

  if (!process?.id) {
    return res.status(404).json({
      message: "Process not found",
    });
  }

  res.json(process);
}));

/**
 * @swagger
 * /trailers/feed:
 *   get:
 *     summary: Get some trailers from the database
 *     tags: [Trailers]
 *     parameters:
 *       - name: limit
 *         in: query
 *         required: false
 *         schema:
 *           type: number
 *           default: 10
 *       - name: page
 *         in: query
 *         required: false
 *         schema:
 *           type: number
 *           default: 1
 *     responses:
 *       200:
 *         description: The list of trailers
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   id:
 *                     type: string
 *                   url:
 *                     type: string
 *                   thumbnailUrl:
 *                     type: string
 *                   title:
 *                     type: string
 *                   processId:
 *                     type: string
 *                   createdAt:
 *                     type: string
 *                   updatedAt:
 *                     type: string
 *                   process:
 *                     type: object
 *                     properties:
 *                       id:
 *                         type: string
 *                       status:
 *                         type: string
 *                       statusDetails:
 *                         type: string
 *                       isCompleted:
 *                         type: number
 *                       serviceName:
 *                         type: string
 *                       services:
 *                         type: string
 *                       name:
 *                         type: string
 *                       lang:
 *                         type: string
 *                       year:
 *                         type: number
 *                       trailerPage:
 *                         type: string
 *                       callbackUrl:
 *                         type: string
 *                       callbackError:
 *                         type: string
 *                       createdAt:
 *                         type: string
 *                       updatedAt:
 *                         type: string
 *                   subtitles:
 *                     type: array
 *                     items:
 *                       type: object
 *                       properties:
 *                         id:
 *                           type: string
 *                         language:
 *                           type: string
 *                         trailerId:
 *                           type: string
 *                         url:
 *                           type: string
 *                         createdAt:
 *                           type: string
 *                         updatedAt:
 *                           type: string
 */
app.get("/trailers/feed", route(async (req, res) => {
  const limit = Math.min(100, Math.max(1, Math.trunc(Number(req.query.limit) || 10)));
  const page = Math.min(10_000, Math.max(1, Math.trunc(Number(req.query.page) || 1)));
  const done = and(eq(processSchema.isCompleted, 1), eq(processSchema.status, PROCESS_STATUS.DONE));
  const ids = db.selectDistinctOn([processSchema.trailerPage], { id: trailersSchema.id })
    .from(trailersSchema)
    .innerJoin(processSchema, eq(trailersSchema.processId, processSchema.id))
    .where(done)
    .orderBy(processSchema.trailerPage, desc(trailersSchema.createdAt), desc(trailersSchema.id))
    .as("latest");
  const [trailers, [total]] = await Promise.all([
    db.select({ trailers: trailersSchema, process: processSchema })
      .from(trailersSchema).innerJoin(ids, eq(ids.id, trailersSchema.id))
      .innerJoin(processSchema, eq(trailersSchema.processId, processSchema.id))
      .orderBy(desc(trailersSchema.createdAt), desc(trailersSchema.id))
      .limit(limit).offset(limit * (page - 1)),
    db.select({ count: sql`count(*)::int` }).from(ids),
  ]);
  res.json({
    items: trailers.map(({ trailers, process }) => ({ ...trailers, process })),
    nextPageCursor: total.count > page * limit ? page + 1 : null,
    total: total.count,
  });
}));

/**
 * @swagger
 * /services:
 *   get:
 *     summary: Get the list of services
 *     tags: [Services]
 *     responses:
 *       200:
 *         description: The list of services
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   name:
 *                     type: string
 *                   friendlyName:
 *                     type: string
 *                   domain:
 *                     type: string
 */
app.get("/services", async (req, res) => {
  let allServices = getServices();
  allServices = allServices.map((service) => {
    delete service.func;

    return service;
  });

  res.json(allServices);
});

/**
 * @swagger
 * /all-status:
 *   get:
 *     summary: Get all the status that a process can have
 *     tags: [Extra]
 *     responses:
 *       200:
 *         description: The list of status
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: string
 */
app.get("/all-status", async (req, res) => {
  return res.json(Object.values(PROCESS_STATUS));
});

app.get("/", (req, res) => {
  res.redirect("/docs");
});

app.use((error, _req, res, _next) => {
  console.error("Trailer API request failed", error.code ?? error.name);
  res.status(error.status === 400 ? 400 : 503).json({ message: "The request could not be processed" });
});

export default app;
