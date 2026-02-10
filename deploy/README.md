# Runner Deployment Templates

- `pm2.ecosystem.config.cjs`: PM2 process definition for 24/7 runner execution.
- `trading-runner.service`: systemd unit template.

## PM2

```bash
cd /path/to/trading-dashboard-v2
npm --prefix apps/runner run build
RUNNER_CWD=/path/to/trading-dashboard-v2/apps/runner pm2 start apps/runner/deploy/pm2.ecosystem.config.cjs
pm2 save
pm2 startup
```

## systemd

```bash
cd /path/to/trading-dashboard-v2
npm --prefix apps/runner run build
sudo cp apps/runner/deploy/trading-runner.service /etc/systemd/system/trading-runner.service
sudo systemctl daemon-reload
sudo systemctl enable --now trading-runner
sudo systemctl status trading-runner
```

Edit the `User` and `WorkingDirectory` fields in the service file before enabling.
