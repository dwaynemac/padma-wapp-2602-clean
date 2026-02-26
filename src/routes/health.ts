import {Router} from "express";
import type {HealthResponse} from "../types/api.js";

export function createHealthRouter(startedAtMs: number): Router {
  const router = Router();

  router.get("/", (_req, res) => {
    const payload: HealthResponse = {
      ok: true,
      service: "wapp-contacts-api",
      time: new Date().toISOString(),
      uptimeSec: Math.floor((Date.now() - startedAtMs) / 1000)
    };
    res.json(payload);
  });

  return router;
}
