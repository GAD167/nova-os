# NOVA OS — Free Cloudflare Worker CORS Relay

Allows the standalone HTTPS Android PWA to call **FreeAI**, **Groq**, **OpenRouter**, and **NVIDIA NIM** without browser CORS blocks even when your Windows laptop is turned off.

## Free Deploy Steps
1. Sign up at https://dash.cloudflare.com (free tier — 100,000 requests/day, no credit card required).
2. From `relay-worker/`:
   ```bash
   npx wrangler login
   npx wrangler deploy
   ```
3. Optional hardening:
   - Set `ALLOWED_ORIGIN` in `wrangler.toml` to your deployed PWA URL (e.g., `https://nova-os.pages.dev`).
   - Add an optional relay gate token:
     ```bash
     npx wrangler secret put RELAY_TOKEN
     ```
4. Paste the deployed `https://nova-os-relay.<subdomain>.workers.dev` URL into **NOVA Settings → Relay Worker URL**.

Zero API keys are stored or logged by the worker.
