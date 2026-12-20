const sermon = require("./sermon");
const gemini = "gemini-4-live-translate";
const model = "gpt-realtime-translate";
const base = "https://api.openai.com/v1/realtime/translations/";

exports.handle = async function (req, res, config, verify, send = fetch) {
  res.set("Cache-Control", "private, no-store");
  const fail = (status, error) => res.status(status).json({error});
  if (req.method === "GET" && req.path === "/api/status") {
    const {apiKey, authDomain, projectId, appId} = config.firebase;
    res.set("X-Sermonizer-GLM", typeof config.ai?.run === "function" ? "bound" : "missing");
    res.set("X-Sermonizer-Profile-Version", sermon.version);
    return res.json({firebase: {apiKey, authDomain, projectId, appId}});
  }
  if (req.method !== "POST" || !["/api/smartfilter", "/api/authorize", "/api/gemini-session", "/api/openai-connect", "/api/openai-session"].includes(req.path)) {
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
    const models = {[model]: "OpenAI Realtime Translate"};
    if (config.geminiKey) models[gemini] = "Gemini 4 Live Translate";
    if (config.geminiKey) models.smartfilter = "SmartFilter Sermonizer";
    return res.json({provider: "openai", models,
      profiles: {andry: "Andry's API"}});
  }
  if (req.path === "/api/smartfilter") {
    return require("./smartfilter").review(req.rawBody, config.smartFilterKey || config.geminiKey, res, send, config.ai);
  }
  if (req.path === "/api/gemini-session") {
    if (!config.geminiKey) return fail(503, "Gemini is not configured.");
    let instructions = sermon.instructions;
    if (req.rawBody?.length) {
      let context;
      try {
        context = JSON.parse(new TextDecoder().decode(req.rawBody));
      } catch {
        return fail(400, "Invalid context.");
      }
      if (![context?.source, context?.translation].every(value => typeof value === "string" && value.length <= 600)) {
        return fail(400, "Invalid context length.");
      }
      if (context.source || context.translation) instructions = sermon.forReconnect(context);
    }
    const setup = {
      model: "models/" + gemini,
      systemInstruction: {parts: [{text: instructions}]},
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      generationConfig: {
        responseModalities: ["AUDIO"],
        translationConfig: {targetLanguageCode: "en", echoTargetLanguage: true},
      },
    };
    try {
      const response = await send("https://generativelanguage.googleapis.com/v1beta/auth_tokens", {
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(15000),
        headers: {"x-goog-api-key": config.geminiKey, "Content-Type": "application/json"},
        body: JSON.stringify({uses: 1, bidiGenerateContentSetup: setup}),
      });
      if (instructions !== sermon.instructions && [400,413].includes(response.status)) return fail(422, "Retry without context.");
      if (response.status === 429) return fail(429, "Gemini quota reached. Check AI Studio limits.");
      if (!response.ok) return res.status(502).json({error: "Gemini rejected session setup (HTTP " + response.status + ").", permanent: response.status < 500});
      const {name} = await response.json();
      if (!name?.startsWith("auth_tokens/")) return fail(502, "Missing Gemini session token.");
      return res.json({token: name, setup, profile: sermon.version});
    } catch {
      return fail(502, "Could not start a Gemini session. Try again.");
    }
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
  const key = config.openaiKey?.trim();
  if (!key || /[^!-~]/.test(key)) return fail(503, "Check the server's OpenAI API key and sync the backend.");
  const rejected = status => {
    if (status === 401 || status === 403) return fail(503, "Check the server's OpenAI key and model access (HTTP " + status + ").");
    if (status === 429) return fail(429, "Check OpenAI credits and usage limits.");
    return fail(502, "OpenAI rejected the translation request (HTTP " + status + ").");
  };
  const body = JSON.stringify({session: {model, audio: {output: {language: "en"}}}});
  // Only retry token creation. Replaying a call could start a second audio session.
  let stage = "session token";
  try {
    let response;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        response = await post("client_secrets", key, "application/json", body);
        if (attempt || ![500, 502, 503, 504].includes(response.status)) break;
        await response.body?.cancel();
      } catch (error) {
        if (attempt || error.name === "AbortError") throw error;
      }
    }
    if (!response.ok) return rejected(response.status);
    const token = await response.json().catch(() => null);
    if (!token?.value) return fail(502, "OpenAI returned an invalid session token response.");
    if (connect) return res.json({connected: true});
    stage = "audio connection";
    const answer = await post("calls", token.value, "application/sdp", req.rawBody);
    if (!answer.ok) return rejected(answer.status);
    return res.type("application/sdp").send(await answer.text());
  } catch (error) {
    const timeout = ["TimeoutError", "AbortError"].includes(error.name);
    return fail(timeout ? 504 : 502, "OpenAI " + stage + (timeout
      ? " timed out. Try again." : " failed. Check backend connectivity to api.openai.com."));
  }
};
