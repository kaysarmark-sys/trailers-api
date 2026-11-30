import { eq } from "drizzle-orm";
import { PROCESS_STATUS } from "../constants.js";
import findProcess from "../db/find-process.js";
import db from "../db/index.js";
import { processSchema } from "../db/schema.js";

const completed = new Set([PROCESS_STATUS.DONE, PROCESS_STATUS.ERROR, PROCESS_STATUS.NO_TRAILERS, PROCESS_STATUS.CANCELLED]);

export default async function processLog({ id, status, description, trailerPage }) {
  const old = await findProcess(id);
  if (!old || old.isCompleted) return;

  await db.update(processSchema).set({
    status,
    statusDetails: description ?? old.statusDetails,
    isCompleted: completed.has(status) ? 1 : 0,
    trailerPage: trailerPage ?? old.trailerPage,
    updatedAt: new Date(),
  }).where(eq(processSchema.id, id));

  if (!old.callbackUrl || old.callbackUrl !== process.env.TRAILER_CALLBACK_URL || status === old.status) return;

  let callbackError = null;
  try {
    const response = await fetch(old.callbackUrl, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(await findProcess(id)),
    });
    if (!response.ok) callbackError = `HTTP ${response.status}`;
  } catch {
    callbackError = "Callback request failed";
  }
  await db.update(processSchema).set({ callbackError }).where(eq(processSchema.id, id));
}
