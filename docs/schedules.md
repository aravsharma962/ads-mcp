# Schedules

Two GitHub workflows call the web app. Both use the same two repository secrets: `CRON_SECRET` (same value as in the web project on Vercel) and `AUTOPILOT_URL` (`https://<your web app>/api/cron/autopilot`).

- `autopilot`: every 3 hours.
- `jobs`: twice an hour. Client checks and alerts, new leads, lead results to Meta, clean-up, and the daily summary in the morning (India time). A job whose feature is off does nothing.

The GitHub upload page can leave out folders whose name starts with a dot. If `jobs` is missing: in the repo choose Add file > Create new file, type `.github/workflows/jobs.yml` as the name, paste the contents and commit. Then Actions > jobs > Run workflow to try it once.
