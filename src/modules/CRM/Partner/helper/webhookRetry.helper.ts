/**
 * Retries due partner webhook deliveries on a fixed cadence (backoff/nextAttemptAt is enforced inside
 * dispatchPending). Runs attributed to the System user; a single-flight guard prevents overlap.
 * Instantiated once at boot and referenced from the App constructor (like the other schedulers).
 */
import schedule from "node-schedule";
import { runAsSystem } from "../../../../core/context/requestContext";
import logger from "../../../../core/logger/logger";
import { dispatchPending } from "../services/partnerEvents.service";

class WebhookRetrySchedulerHelper {
  private running = false;
  constructor() {
    // Every 5 minutes: push any PENDING/FAILED deliveries whose nextAttemptAt has arrived.
    schedule.scheduleJob("*/5 * * * *", () => {
      if (this.running) return;
      this.running = true;
      runAsSystem(() => dispatchPending())
        .catch((e: any) => logger.error(`[webhookRetry] job failed: ${e?.message || e}`))
        .finally(() => { this.running = false; });
    });
  }
}

export default new WebhookRetrySchedulerHelper();
