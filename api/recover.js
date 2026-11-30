import { and, eq, isNull, lt, or } from "drizzle-orm";
import db, { ensureDatabase } from "../src/db/index.js";
import { processSchema } from "../src/db/schema.js";
import { enqueueProcess } from "../src/queue.js";

export default async function recover(req, res) {
  if (!process.env.CRON_SECRET || req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).end();
  }
  await ensureDatabase();
  const jobs = await db.select({ id: processSchema.id }).from(processSchema)
    .where(and(eq(processSchema.isCompleted, 0),
      lt(processSchema.updatedAt, new Date(Date.now() - 10 * 60_000)),
      or(isNull(processSchema.lockedUntil), lt(processSchema.lockedUntil, new Date()))))
    .orderBy(processSchema.updatedAt).limit(50);
  const results = await Promise.allSettled(jobs.map(({ id }) => enqueueProcess(id, true)));
  const failed = results.filter(({ status }) => status === "rejected").length;
  return res.status(failed ? 503 : 200).json({ recovered: jobs.length - failed, failed });
}
