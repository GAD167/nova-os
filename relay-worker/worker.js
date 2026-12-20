/**
 * NOVA OS — Free-Tier Cloudflare Worker CORS Relay.
 * Proxies /freeai/*, /groq/*, /openrouter/*, and /nvidia/* with strict CORS
 * and unbuffered SSE streaming so the standalone Android PWA works when laptop is off.
 * Never logs or stores API keys.
 */

const ROUTES = {
  freeai: 'https://www.freeai.com/api',
  groq: 'https://api.groq.com/openai',
  openrouter: 'https://openrouter.ai/api',
  nvidia: 'https://integrate.api.nvidia.com',
};

function corsHeaders(env, origin) {
  const allowed = (env.ALLOWED_ORIGIN || '*').trim();
  const allowOrigin =
    allowed === '*'
      ? '*'
      : allowed.split(',').map((s) => s.trim()).includes(origin)
        ? origin
        : allowed.split(',')[0].trim();

  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Relay-Token',
    'Access-Control-Max-Age': '86400',
  };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(env, origin);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    if (env.RELAY_TOKEN) {
      const provided = (request.headers.get('X-Relay-Token') || '').trim();
      if (provided !== env.RELAY_TOKEN.trim()) {
        return new Response(JSON.stringify({ error: 'Invalid relay token' }), {
          status: 401,
          headers: { ...cors, 'Content-Type': 'application/json' },
        });
      }
    }

    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);
    const prefix = parts[0];
    const base = ROUTES[prefix];

    if (!base) {
      return new Response(JSON.stringify({ ok: true, routes: Object.keys(ROUTES) }), {
        status: url.pathname === '/' ? 200 : 404,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const targetUrl = `${base}/${parts.slice(1).join('/')}${url.search}`;
    const fwdHeaders = new Headers();
    fwdHeaders.set('Accept-Encoding', 'identity');
    const auth = request.headers.get('Authorization');
    const ctype = request.headers.get('Content-Type');
    if (auth) fwdHeaders.set('Authorization', auth);
    if (ctype) fwdHeaders.set('Content-Type', ctype);

    const upstream = await fetch(targetUrl, {
      method: request.method,
      headers: fwdHeaders,
      body: request.method === 'POST' ? request.body : undefined,
    });

    const outHeaders = new Headers(cors);
    const outType = upstream.headers.get('Content-Type') || 'application/json';
    outHeaders.set('Content-Type', outType);
    if (outType.includes('text/event-stream')) {
      outHeaders.set('Cache-Control', 'no-cache, no-transform');
      outHeaders.set('X-Accel-Buffering', 'no');
    }

    return new Response(upstream.body, {
      status: upstream.status,
      headers: outHeaders,
    });
  },
};
