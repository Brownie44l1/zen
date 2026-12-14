const dataDir = process.env.DATA_DIR || "/data";

export const config = {
  port: Number(process.env.PORT || 3000),
  bindHost: process.env.BIND_HOST || "0.0.0.0",
  dataDir,
  dbPath: process.env.DB_PATH || `${dataDir}/zen.db`,
  workDir: process.env.WORK_DIR || "/tmp/zen-builds",
  caddyAdminUrl: process.env.CADDY_ADMIN_URL || "http://172.30.0.10:2019",
  appNetwork: process.env.APP_NETWORK || "zen-app-net",
  appDomain: process.env.APP_DOMAIN || "localhost",
  appInternalPort: Number(process.env.APP_INTERNAL_PORT || 3000),
  healthcheckTimeoutMs: Number(process.env.HEALTHCHECK_TIMEOUT_MS || 30000),
  maxUploadBytes: Number(process.env.MAX_UPLOAD_BYTES || 100 * 1024 * 1024),
  keepImagesPerApp: Number(process.env.KEEP_IMAGES_PER_APP || 3),
};
