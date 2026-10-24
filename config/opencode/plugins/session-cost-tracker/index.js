import { drain, migrateIfNeeded } from "../../lib/session-cost-tracker-core.ts";
import { handleSessionEvent } from "../../lib/session-cost-tracker-events.ts";

const plugin = {
  id: "session-cost-tracker",
  async setup(ctx) {
    await migrateIfNeeded();
    const controller = new AbortController();
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          await handleSessionEvent(event);
        }
      } catch {
        // subscription ends when the plugin unloads
      }
    })();
    return async () => {
      controller.abort();
      await drain();
    };
  },
};

export default plugin;
