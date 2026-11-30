import { QueueClient } from "@vercel/queue";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import db, { ensureDatabase } from "../src/db/index.js";
import { processSchema } from "../src/db/schema.js";
import { PROCESS_STATUS } from "../src/constants.js";
import worker from "../src/worker.js";
import processLog from "../src/utils/process-log.js";
import getServices from "../src/services/index.js";

export const runDownload = async ({ processId }, { deliveryCount }) => {
  if (typeof processId !== "string") return;
  await ensureDatabase();
  const now = new Date();
  const [job] = await db.update(processSchema)
    .set({ lockedUntil: new Date(now.getTime() + 330_000) })
    .where(and(eq(processSchema.id, processId), eq(processSchema.isCompleted, 0),
      or(isNull(processSchema.lockedUntil), lt(processSchema.lockedUntil, now))))
    .returning();
  if (!job) {
    const [existing] = await db.select({ isCompleted: processSchema.isCompleted })
      .from(processSchema).where(eq(processSchema.id, processId));
    if (existing?.isCompleted === 0) throw new Error("Trailer download is already running");
    return;
  }

  try {
    const services = getServices().filter(({ name }) => job.services.split("|").includes(name));
    await worker({ ...job, processId, services, year: job.year == null ? null : String(job.year) });
  } catch (error) {
    if (deliveryCount >= 5) {
      await processLog({ id: processId, status: PROCESS_STATUS.ERROR, description: "Trailer processing failed after retries" });
      return;
    }
    throw error;
  } finally {
    await db.update(processSchema).set({ lockedUntil: null })
      .where(and(eq(processSchema.id, processId), eq(processSchema.lockedUntil, job.lockedUntil)));
  }
};

export default new QueueClient().handleNodeCallback(runDownload, {
  visibilityTimeoutSeconds: 330,
  retry: () => ({ afterSeconds: 90 }),
});
