'use strict';

const app = require('./app');
const config = require('./config');
const { connectDatabase, disconnectDatabase } = require('./config/database');

/**
 * Startup sequence:
 *   Load configuration
 *      ↓
 *   Initialize application
 *      ↓
 *   Connect MongoDB
 *      ↓
 *   Start HTTP server
 *
 * The HTTP server only listens after the database connection succeeds.
 * On connection failure the process exits with a non-zero status.
 */
async function start() {
  await connectDatabase();

  const server = app.listen(config.port, () => {
    console.log(
      `[taqwa] Server started on http://localhost:${config.port} (env: ${config.env})`
    );
  });

  let shuttingDown = false;

  const shutdown = async (signal) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`[taqwa] ${signal} received, shutting down...`);

    server.close(async () => {
      await disconnectDatabase();
      console.log('[taqwa] Shutdown complete');
      process.exit(0);
    });

    // Drop lingering keep-alive connections so close() can complete.
    server.closeAllConnections();

    // Safety net: never hang forever on shutdown.
    setTimeout(() => {
      console.error('[taqwa] Shutdown timed out, forcing exit');
      process.exit(1);
    }, 15000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

start().catch((err) => {
  console.error(`[taqwa] ${err.message}`);
  console.error('[taqwa] Application startup aborted.');
  process.exit(1);
});
