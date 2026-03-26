const dotenv = require("dotenv");
const { Appsignal } = require("@appsignal/nodejs");

function parseBoolean(value, fallback) {
  if (typeof value === "undefined" || value === "") {
    return fallback;
  }

  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

dotenv.config({
  // In local development/test, prefer the repo's .env values over inherited shell variables.
  override: process.env.NODE_ENV !== "production"
});

const pushApiKey = process.env.APPSIGNAL_PUSH_API_KEY?.trim();
const name = process.env.APPSIGNAL_APP_NAME?.trim();
const environment = process.env.APPSIGNAL_APP_ENV?.trim() || process.env.NODE_ENV || "development";
const hostname = process.env.APPSIGNAL_HOSTNAME?.trim();
const active = parseBoolean(process.env.APPSIGNAL_ACTIVE, false) && Boolean(pushApiKey && name);

if (active) {
  new Appsignal({
    active: true,
    name,
    pushApiKey,
    environment,
    hostname: hostname || undefined
  });
}
