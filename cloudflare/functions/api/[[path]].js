import {createRemoteJWKSet, jwtVerify} from "jose";
import api from "../../../functions/api.js";

const keys = createRemoteJWKSet(new URL(
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"
));

export async function verifyFirebase(token, project, keySet = keys) {
  const {payload} = await jwtVerify(token, keySet, {
    algorithms: ["RS256"], issuer: "https://securetoken.google.com/" + project,
    audience: project, requiredClaims: ["sub", "exp", "iat", "auth_time"],
  });
  const now = Date.now() / 1000;
  if (typeof payload.sub !== "string" || !payload.sub || payload.sub.length > 128 ||
      typeof payload.auth_time !== "number" || payload.auth_time > now || payload.iat > now) {
    throw new Error("Invalid Firebase claims");
  }
  return payload;
}

const frontends = new Set(["https://sermonizer.web.app", "https://sermonizer.firebaseapp.com"]);

export async function onRequest({request, env}) {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin && !frontends.has(origin)) {
    return new Response(null, {status: 403, headers: {"Vary": "Origin"}});
  }
  const response = request.method === "OPTIONS"
    ? new Response(null, {status: 204, headers: {
        "Access-Control-Allow-Methods": "GET, POST",
        "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Sermonizer-Model, X-Sermonizer-Profile",
        "Access-Control-Max-Age": "3600",
      }})
    : await handleRequest(request, env);
  response.headers.set("Vary", "Origin");
  if (frontends.has(origin)) response.headers.set("Access-Control-Allow-Origin", origin);
  return response;
}

async function handleRequest(request, env) {
  const json = (data, status) => Response.json(data, {status, headers: {"Cache-Control": "private, no-store"}});
  if (!env.SERMONIZER_CONFIG) return json({error: "Missing server configuration."}, 503);
  const config = JSON.parse(env.SERMONIZER_CONFIG);
  config.ai = env.AI;
  const path = new URL(request.url).pathname;
  const type = request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  let rawBody;
  const contextRequest = ["/api/gemini-session", "/api/smartfilter"].includes(path) && request.body;
  if (contextRequest || (path === "/api/openai-session" && request.method === "POST")) {
    if (!contextRequest && (type !== "application/sdp" || !request.body)) return json({error: "Expected audio offer."}, 400);
    const reader = request.body.getReader();
    const bytes = new Uint8Array(path === "/api/smartfilter" ? 16384 : contextRequest ? 8192 : 65536);
    let size = 0;
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (size + value.length > bytes.length) {
        await reader.cancel();
        return json({error: "Request too large."}, 413);
      }
      bytes.set(value, size);
      size += value.length;
    }
    // Pages may provide a readable but empty stream for the initial POST.
    if (contextRequest && size > 0 && type !== "application/json") {
      return json({error: "Expected JSON."}, 415);
    }
    if (size > 0) rawBody = bytes.subarray(0, size);
  }
  // Use the shared authorization and OpenAI session handler.
  const req = {path, method: request.method, rawBody, is: t => type === t, get: k => request.headers.get(k)};
  const headers = new Headers();
  const res = {
    code: 200,
    set(k,v) { headers.set(k,v); },
    status(code) { this.code = code; return this; },
    json(data) { return Response.json(data, {status: this.code, headers}); },
    type(t) { headers.set("Content-Type", t); return this; },
    send(body) { return new Response(body, {headers, status: this.code}); },
  };
  return api.handle(req, res, config, token => verifyFirebase(token, config.firebase.projectId));
}
