# Video and Reel ads

## Turn it on
1. Supabase, SQL Editor: run `supabase/migrations/019_creative_videos.sql`. It makes two tables and the private `creative-videos` bucket. Safe to run twice.
2. Deploy the hub and the web app. No new environment variables. The hub's `SUPABASE_URL` must be the same project as `NEXT_PUBLIC_SUPABASE_URL` in the web app, or the hub refuses every video.
3. Optional: call `POST /api/cron/videos` once a day with the `x-cron-secret` header. It deletes uploads that were never finished.

## Use it
1. Client, Creative, Videos: upload an MP4 or MOV, up to 50 MB. A client can have 20 videos and 300 MB.
2. Pick a cover picture. Without one, Meta picks a picture itself.
3. New campaign, in the ad step: choose Video, pick one, press "Send this video to Meta" and wait until it says Meta has the video.
4. Create the ad. It is made paused. Website, form and WhatsApp ads all work with a video.

Sending to Meta needs both write switches (`META_WRITES_ENABLED` in web, `ENABLE_META_WRITES` in the hub) and the agency owner.

## Good to know
- The file goes from the browser straight to storage. The server decides where it goes, then checks its real size and first bytes before listing it.
- Supabase Free has 1 GB of storage for the whole project, and every play of a video uses its monthly traffic.
- If Meta does not answer in time, the app says so and lets you send again. A second copy in Meta's video library costs nothing.
- Length and shape are read in the browser and only used for advice.
