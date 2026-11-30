require("dotenv").config();
const express = require("express");
const path = require("path");
const bodyParser = require("body-parser");
const cookieParser = require("cookie-parser");
const morgan = require("morgan");
const cors = require("cors");
const logger = require("./services/logger");
const requestId = require("./middleware/requestId");
const { dbConnect, dbDisconnect } = require("./config/dbConnect");
const authRouter = require("./routes/authRouter");
const productRouter = require("./routes/productRouter");
const storeRouter = require("./routes/storeRouter");
const deliveryAgentRouter = require("./routes/deliveryAgentRouter");
const paymentRouter = require("./routes/paymentRouter");
const orderRouter = require("./routes/orderRouter");
const checkoutRouter = require("./routes/checkoutRouter");
const locationTrackingRouter = require("./routes/locationTrackingRouter");
const ratingRouter = require("./routes/ratingRouter");
const notificationRouter = require("./routes/notificationRouter");
const bankRouter = require("./routes/bankRouter");
const walletRouter = require("./routes/walletRouter");
const wishlistRouter = require("./routes/wishlistRouter");
const favouriteRouter = require("./routes/favouriteRouter");
const sellerDiscoveryRouter = require("./routes/sellerDiscoveryRouter");
const mapsRouter = require("./routes/mapsRouter");
const billPaymentRouter = require("./routes/billPaymentRouter");
const adminRouter = require("./routes/adminRouter");
const searchRouter = require("./routes/searchRouter");
const uploadRouter = require("./routes/uploadRouter");
const homeRouter = require("./routes/homeRouter");
const supportRouter = require("./routes/supportRouter");
const { notFound, errorHandler } = require("./middleware/errorHandler");
const { swaggerUi, specs } = require("./swagger");
const LocationWebSocketServer = require("./websocket/locationWebSocket");
const StoreOrdersWebSocketServer = require("./websocket/storeOrdersWebSocket");
const { attachWebSockets } = require("./websocket/upgradeRouter");
const { startCron } = require("./services/pendingPaymentCron");
const paymentQueue = require("./services/paymentQueue");
const taskQueue = require("./services/taskQueue");
const audit = require("./services/auditService");
const redisClient = require("./config/redisClient");

// ── Attach global uncaughtException / unhandledRejection handlers ─────────────
// Must be called before any async work starts so nothing slips through.
logger.setupGlobalHandlers();

const app = express();

// Behind the host's load balancer, req.ip is the balancer's address unless
// Express is told how many proxy hops to trust. Set TRUST_PROXY to that hop
// count (1 on Heroku/Render-style hosts) so req.ip is the client's real
// address — rate limits and audit logs depend on it. Never trust the raw
// X-Forwarded-For header: its left-most entry is whatever the client sent.
if (process.env.TRUST_PROXY) {
  const hops = Number(process.env.TRUST_PROXY);
  app.set("trust proxy", Number.isInteger(hops) ? hops : process.env.TRUST_PROXY);
}

app.disable("x-powered-by");

// Baseline security headers for an API that also serves Swagger UI and the
// static client guides (no CSP: Swagger UI needs inline scripts).
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (process.env.NODE_ENV === "production") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});

// CORS: browsers may call the API with credentials (the refresh cookie) only
// from the origins in CORS_ORIGINS (comma-separated, e.g.
// "https://wigomarket.com,https://admin.wigomarket.com"). Mobile apps send no
// Origin and are unaffected. Unset, every origin is allowed — fine in
// development, flagged loudly in production.
const corsOrigins = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((o) => o.trim().replace(/\/$/, ""))
  .filter(Boolean);
if (!corsOrigins.length && process.env.NODE_ENV === "production") {
  logger.warn("CORS_ORIGINS is not set: any website can make credentialed requests to this API");
}
app.use(
  cors({
    origin: corsOrigins.length ? corsOrigins : true,
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
  }),
);

// Attach a unique x-request-id to every request (used in error handler + audit logs)
app.use(requestId);

app.get("/", (req, res) => {
  res.send(
    `<a href="/api-docs">API Docs</a> &middot; <a href="/docs">Client guides</a>`,
  );
});
app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(specs));

// Client integration guides (public/docs). Served straight from the repo so
// they ship with every deploy — nothing is written to disk at runtime, which
// the ephemeral filesystem would lose anyway. `extensions` lets the frontend
// link to /docs/maps-integration without the .html suffix.
app.use(
  "/docs",
  express.static(path.join(__dirname, "public", "docs"), {
    extensions: ["html"],
    maxAge: "1h",
  }),
);

// Keep the raw bytes: payment webhooks are signed over the exact body.
app.use(
  bodyParser.json({
    verify: (req, res, buf) => {
      req.rawBody = buf;
    },
  }),
);
app.use(bodyParser.urlencoded({ extended: false }));

// HTTP request logging — pipe morgan through Winston so it goes to all transports
app.use(
  morgan("combined", {
    stream: {
      write: (message) => logger.http(message.trim()),
    },
    // Skip health-check pings from cluttering logs
    skip: (req) => req.originalUrl === "/",
  }),
);

app.use(cookieParser());

app.use("/api/user", authRouter);
app.use("/api/product", productRouter);
app.use("/api/store", storeRouter);
app.use("/api/delivery-agent", deliveryAgentRouter);
app.use("/api/payment", paymentRouter);
app.use("/api/order", orderRouter);
app.use("/api/checkout", checkoutRouter);
app.use("/api/location", locationTrackingRouter);
app.use("/api/rating", ratingRouter);
app.use("/api/notifications", notificationRouter);
app.use("/api/banks", bankRouter);
app.use("/api/flutterwave", bankRouter); // deprecated alias of /api/banks
app.use("/api", walletRouter);
app.use("/api/wishlist", wishlistRouter);
app.use("/api/favourites", favouriteRouter);
app.use("/api/sellers", sellerDiscoveryRouter);
app.use("/api/maps", mapsRouter);
app.use("/api/bills", billPaymentRouter);
app.use("/api/admin", adminRouter);
app.use("/api/search", searchRouter);
app.use("/api/upload", uploadRouter);
app.use("/api/home", homeRouter);
app.use("/api/support", supportRouter);

app.use(notFound);
app.use(errorHandler);

const PORT = process.env.PORT || 5001;
let server;
let locationWebSocket;
let storeOrdersWebSocket;

// Start server with database connection
const startServer = async () => {
  try {
    // Connect to database with retry logic
    await dbConnect();

    // Enable persistent log transports now that the DB is connected
    logger.enableMongoTransport(); // stores info+ in app_logs collection
    logger.enableAxiomTransport(); // optional: free external viewer (set AXIOM_TOKEN + AXIOM_DATASET)

    // Start HTTP server
    server = app.listen(PORT, () => {
      logger.info(`Server running on port ${PORT}`);
      logger.info(`API docs: http://localhost:${PORT}/api-docs`);
    });

    // WebSocket servers: live rider locations, and live orders for sellers'
    // dashboards. Upgrades are routed by path (see websocket/upgradeRouter).
    locationWebSocket = new LocationWebSocketServer();
    storeOrdersWebSocket = new StoreOrdersWebSocketServer();
    attachWebSockets(server, {
      "/ws/location": locationWebSocket,
      "/ws/orders": storeOrdersWebSocket,
    });
    logger.info("WebSocket servers initialized (/ws/location, /ws/orders)");

    // Start pending-payment recovery cron (after DB is ready)
    startCron();

    // Initialise payment queue (BullMQ + Redis, with in-process fallback)
    await paymentQueue.init();

    // Initialise secondary task queue (Email, Push, Bill API)
    await taskQueue.init();
  } catch (error) {
    logger.error("Failed to start server", {
      error: error.message,
      stack: error.stack,
    });
    process.exit(1);
  }
};

// Graceful shutdown handler
const gracefulShutdown = async (signal) => {
  logger.info(`${signal} received — shutting down gracefully`);

  try {
    if (locationWebSocket) {
      locationWebSocket.close();
    }
    if (storeOrdersWebSocket) {
      storeOrdersWebSocket.close();
    }
    if (locationWebSocket || storeOrdersWebSocket) {
      logger.info("WebSocket servers closed");
    }

    if (server) {
      await new Promise((resolve) => {
        server.close(() => {
          logger.info("HTTP server closed");
          resolve();
        });
      });
    }

    await paymentQueue.close();
    logger.info("Payment queue closed");

    await taskQueue.close();
    logger.info("Task queue closed");

    // After the queues, which run on top of it.
    await redisClient.quit().catch(() => redisClient.disconnect());
    logger.info("Redis connection closed");

    // Drain buffered audit entries while the connection is still open — after
    // dbDisconnect() they cannot be written and would be lost.
    await audit.flush();
    logger.info("Audit buffer flushed");

    await dbDisconnect();
    logger.info("Database disconnected — process exiting cleanly");
    process.exit(0);
  } catch (error) {
    logger.error("Error during shutdown", { error: error.message });
    process.exit(1);
  }
};

// Register shutdown handlers
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT")); // Ctrl+C

// Start the server only when run directly (not during tests)
if (require.main === module) {
  startServer();
}

module.exports = app;
