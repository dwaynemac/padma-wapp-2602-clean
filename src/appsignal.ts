import {Appsignal} from "@appsignal/nodejs";
import dotenv from "dotenv";
import {loadConfig} from "./config.js";

let cachedAppsignal: Appsignal | null = null;

export function initializeAppsignal(): Appsignal | null {
  if (cachedAppsignal) {
    return cachedAppsignal;
  }

  dotenv.config({
    // In local development/test, prefer the repo's .env values over any inherited shell variables.
    override: process.env.NODE_ENV !== "production"
  });

  const config = loadConfig();
  if (!config.appsignalActive || !config.appsignalPushApiKey || !config.appsignalAppName) {
    return null;
  }

  cachedAppsignal = new Appsignal({
    active: true,
    name: config.appsignalAppName,
    pushApiKey: config.appsignalPushApiKey,
    environment: config.appsignalAppEnv,
    hostname: config.appsignalHostname ?? undefined
  });

  return cachedAppsignal;
}
