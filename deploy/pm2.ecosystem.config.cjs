const path = require("node:path");

const runnerCwd = process.env.RUNNER_CWD || path.resolve(__dirname, "..");

module.exports = {
  apps: [
    {
      name: process.env.RUNNER_PM2_NAME || "trading-runner-bybit",
      cwd: runnerCwd,
      script: "npm",
      args: "run start",
      interpreter: "none",
      instances: 1,
      autorestart: true,
      watch: false,
      time: true,
      max_restarts: 100,
      min_uptime: "10s",
      env: {
        NODE_ENV: "production",
      },
    },
  ],
};
