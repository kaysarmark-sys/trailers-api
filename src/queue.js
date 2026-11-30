import { send } from "@vercel/queue";

export const topic = "trailer-downloads";

export function enqueueProcess(processId, recovery = false) {
  const idempotencyKey = recovery ? `${processId}:recovery:${new Date().toISOString().slice(0, 10)}` : processId;
  return send(topic, { processId }, { idempotencyKey, retentionSeconds: 172800 });
}
