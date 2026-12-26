/**
 * Click & Go Delivery — Cloudflare Worker (PWA Static Assets + RFC 8291 Web Push)
 * Zero external dependencies — uses native Web Crypto API (100% Free Tier).
 *
 * Required Cloudflare Secrets (Settings -> Variables and Secrets):
 *   - VAPID_JWK          (JSON string from vapid_keys.txt)
 *   - VAPID_PUBLIC_KEY   (base64url public key from vapid_keys.txt)
 *   - VAPID_SUBJECT      (e.g. mailto:admin@clickgo-sy.workers.dev)
 *   - PUSH_SHARED_SECRET (random secret shared with Apps Script Main V14)
 */

const enc = new TextEncoder();

function b64uEncode(bytes) {
  let bin = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64uDecode(str) {
  const norm = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = '='.repeat((4 - (norm.length % 4)) % 4);
  const bin = atob(norm + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concatBytes(...arrays) {
  const total = arrays.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

async function hmacSha256(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey(
    'raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, dataBytes));
}

async function hkdf(salt, ikm, info, length) {
  const prk = await hmacSha256(salt, ikm);
  const t = await hmacSha256(prk, concatBytes(info, new Uint8Array([1])));
  return t.slice(0, length);
}

// Create VAPID Authorization header (ES256 JWT)
async function buildVapidAuthHeader(endpoint, env) {
  const origin = new URL(endpoint).origin;
  const header = b64uEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const payload = b64uEncode(enc.encode(JSON.stringify({
    aud: origin,
    exp,
    sub: env.VAPID_SUBJECT || 'mailto:admin@clickgo-sy.workers.dev'
  })));
  const unsigned = `${header}.${payload}`;
  const jwk = typeof env.VAPID_JWK === 'string' ? JSON.parse(env.VAPID_JWK) : env.VAPID_JWK;
  const key = await crypto.subtle.importKey(
    'jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']
  );
  const sig = new Uint8Array(await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned)
  ));
  return `vapid t=${unsigned}.${b64uEncode(sig)}, k=${env.VAPID_PUBLIC_KEY}`;
}

// Encrypt payload per RFC 8291 (aes128gcm)
async function encryptWebPushPayload(subscription, payloadStr) {
  const clientPubBytes = b64uDecode(subscription.keys.p256dh);
  const authSecret = b64uDecode(subscription.keys.auth);

  const clientPubKey = await crypto.subtle.importKey(
    'raw', clientPubBytes, { name: 'ECDH', namedCurve: 'P-256' }, true, []
  );
  const localKeyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']
  );
  const localPubBytes = new Uint8Array(await crypto.subtle.exportKey('raw', localKeyPair.publicKey));
  const sharedSecret = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'ECDH', public: clientPubKey }, localKeyPair.privateKey, 256
  ));

  const keyInfo = concatBytes(enc.encode('WebPush: info\0'), clientPubBytes, localPubBytes);
  const ikm = await hkdf(authSecret, sharedSecret, keyInfo, 32);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const plaintext = concatBytes(enc.encode(payloadStr), new Uint8Array([2])); // delimiter 0x02
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce }, aesKey, plaintext
  ));

  const rs = new Uint8Array([0, 0, 16, 0]); // record size 4096
  const idlen = new Uint8Array([localPubBytes.length]);
  return concatBytes(salt, rs, idlen, localPubBytes, ciphertext);
}

async function sendOnePush(sub, payloadJson, env) {
  const body = await encryptWebPushPayload(sub, payloadJson);
  const authHeader = await buildVapidAuthHeader(sub.endpoint, env);
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      'Authorization': authHeader,
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      'TTL': '86400',
      'Urgency': 'high'
    },
    body
  });
  return { status: res.status, endpoint: sub.endpoint };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/health') {
      return new Response(JSON.stringify({ ok: true, service: 'clickgo-pwa-push' }), {
        headers: { 'Content-Type': 'application/json' }
      });
    }

    if (url.pathname === '/send-push' && request.method === 'POST') {
      const secret = request.headers.get('X-Push-Secret') || '';
      if (!env.PUSH_SHARED_SECRET || secret !== env.PUSH_SHARED_SECRET) {
        return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), {
          status: 401, headers: { 'Content-Type': 'application/json' }
        });
      }
      if (!env.VAPID_JWK || !env.VAPID_PUBLIC_KEY) {
        return new Response(JSON.stringify({ ok: false, error: 'VAPID secrets missing' }), {
          status: 500, headers: { 'Content-Type': 'application/json' }
        });
      }

      const data = await request.json();
      const subs = Array.isArray(data.subscriptions) ? data.subscriptions : [];
      const payloadJson = JSON.stringify({
        title: data.title || 'Click & Go Delivery',
        body: data.body || 'يوجد طلب جديد',
        tag: data.tag || 'clickgo-order',
        url: data.url || '/',
        orderId: data.orderId || ''
      });

      const results = await Promise.allSettled(subs.map((s) => sendOnePush(s, payloadJson, env)));
      let sent = 0;
      const expiredEndpoints = [];
      const failures = [];
      for (const r of results) {
        if (r.status === 'fulfilled') {
          if (r.value.status >= 200 && r.value.status < 300) sent++;
          else if (r.value.status === 404 || r.value.status === 410) expiredEndpoints.push(r.value.endpoint);
          else failures.push(r.value.status);
        } else {
          failures.push(String(r.reason));
        }
      }

      return new Response(JSON.stringify({ ok: true, sent, expiredEndpoints, failures }), {
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // Serve static PWA files from ./public
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('Assets binding missing', { status: 500 });
  }
};
