const model = "gpt-realtime-translate";
const base = "https://api.openai.com/v1/realtime/translations/";

exports.handle = async function (req, res, config, verify, send = fetch) {
  res.set("Cache-Control", "private, no-store");
  const fail = (status, error) => res.status(status).json({error});
  if (req.method === "GET" && req.path === "/api/status") {
    const {apiKey, authDomain, projectId, appId} = config.firebase;
    return res.json({firebase: {apiKey, authDomain, projectId, appId}});
  }
  if (req.method !== "POST" || !["/api/authorize", "/api/openai-connect", "/api/openai-session"].includes(req.path)) {
    return fail(404, "Unknown endpoint.");
  }
  const token = /^Bearer (\S+)$/i.exec(req.get("Authorization") || "");
  if (!token) return fail(401, "Sign in first.");
  let user;
  try {
    user = await verify(token[1]);
  } catch {
    return fail(401, "Sign in again to continue.");
  }
  if (user.email_verified !== true || user.firebase?.sign_in_provider !== "google.com" ||
      !user.email || !config.allowedEmails.includes(user.email.toLowerCase())) {
    return fail(403, "This email is not approved for Sermonizer.");
  }
  if (req.path === "/api/authorize") {
    return res.json({provider: "openai", models: {[model]: "OpenAI Realtime Translate"},
      profiles: {andry: "Andry's API"}});
  }
  if (req.get("X-Sermonizer-Model") !== model || req.get("X-Sermonizer-Profile") !== "andry") {
    return fail(400, "Choose a supported model and API profile.");
  }
  const connect = req.path === "/api/openai-connect";
  if (!connect && (!req.is("application/sdp") || !req.rawBody || req.rawBody.length > 65536 ||
      new TextDecoder().decode(req.rawBody.subarray(0, 5)) !== "v=0\r\n")) {
    return fail(400, "Invalid browser audio session.");
  }
  // Workers supports manual redirects. Reject 3xx via response.ok without forwarding credentials.
  const post = (path, key, type, body) => send(base + path, {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(15000),
    headers: {Authorization: "Bearer " + key, "Content-Type": type}, body,
  });
  const rejected = status => fail(502, status === 429 ? "Check OpenAI credits and usage limits." :
    "OpenAI rejected the translation request (HTTP " + status + ").");
  try {
    const response = await post("client_secrets", config.openaiKey, "application/json",
      JSON.stringify({session: {model, audio: {output: {language: "en"}}}}));
    if (!response.ok) return rejected(response.status);
    const {value} = await response.json();
    if (!value) return fail(502, "Missing OpenAI session token.");
    if (connect) return res.json({connected: true});
    const answer = await post("calls", value, "application/sdp", req.rawBody);
    if (!answer.ok) return rejected(answer.status);
    return res.type("application/sdp").send(await answer.text());
  } catch {
    return fail(502, "Could not reach OpenAI. Try again.");
  }
};
