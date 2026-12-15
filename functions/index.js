const {onRequest} = require("firebase-functions/v2/https");
const {defineSecret} = require("firebase-functions/params");
const {initializeApp} = require("firebase-admin/app");
const {getAuth} = require("firebase-admin/auth");
const {handle} = require("./api");

initializeApp();
const config = defineSecret("SERMONIZER_CONFIG");
exports.sermonizerApi = onRequest({
  region: "us-central1", secrets: [config], maxInstances: 3, timeoutSeconds: 45,
  invoker: "public",
}, (req, res) => handle(req, res, JSON.parse(config.value()), token => getAuth().verifyIdToken(token)));
