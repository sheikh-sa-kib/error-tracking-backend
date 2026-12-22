// ─── Worker Main Process ───
import { startWorker } from './start.js';

startWorker()
  .then((stop) => {
    const shutdown = async (signal: string) => {
      console.log(`\n[Worker] Received ${signal}, closing worker gracefully...`);
      try {
        await stop();
        console.log('[Worker] Worker shut down cleanly.');
        process.exit(0);
      } catch (err) {
        console.error('[Worker] Error during shutdown:', err);
        process.exit(1);
      }
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  })
  .catch((err) => {
    console.error('[Worker] Fatal error on startup:', err);
    process.exit(1);
  });
