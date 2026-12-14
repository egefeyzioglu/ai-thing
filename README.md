# ai-thing

## TODOs

- [X] #48 Generated image components sometimes get stuck in the "generating" state and need a refresh to display correctly
- [X] #28 Failed generations don't show up as failed in the UI
- [X] #21 `resolution` ignored for OpenAI gen
- [X] #52 Support multiple projects
- [X] #49 Reference Images: Move drop target to the bottom
- [X] #54 Persist generated image MIME types and use them when reusing as reference images
- [X] #47 Rewrite GPT Image 2
- [X] #24 `generateImageOpenAI` should pass thru a model slug
- [X] #26 Local storage keys should be centralized
- [X] #55 Usage page and proper rate limiting
- [ ] #51 Recall previous prompts via up arrow (like cli)
- [ ] #19 Light/dark mode switching isn't implemented

## Hosted images

Before enabling the integration, apply the additive Drizzle migration to the same database as the web app. Set a random `CRON_SECRET` in Vercel for the daily cleanup job and enable a 300-second function duration. Set `HOSTED_DAILY_CREDITS` to limit total requested credits over a rolling day (default 10,000, zero disables new jobs). Existing web usage and hosted jobs share each account's monthly allowance.

The environment opens `/connect` for Clerk approval. Codes expire after ten minutes. Environment access expires after 90 days or when revoked. Prompts and inline references stay in the job until settlement. Private results are removed on acknowledgement or by the daily cleanup after 24 hours. The cleanup also releases abandoned reservations. Monitor the scheduled function for errors.
