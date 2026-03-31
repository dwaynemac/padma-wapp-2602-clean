import {Router} from "express";
import type {Logger} from "pino";
import {AppError} from "../errors.js";
import type {AccountManagerPort} from "../services/accountManager.js";
import type {
  ContactCheckResponse,
  ContactAvatarResponse,
  ContactListResponse,
  ContactResponse,
  ConversationResponse,
  SendMessageResponse,
  SendTextMessageRequest
} from "../types/api.js";
import type {ContactAvatarQuality} from "../types/domain.js";
import {assertValidAccountId} from "../utils/accountId.js";
import {parseLimit} from "../utils/pagination.js";

interface ContactsRouterDeps {
  accountManager: AccountManagerPort;
  logger: Logger;
}

export function createContactsRouter({accountManager, logger}: ContactsRouterDeps): Router {
  const router = Router();
  const routeLogger = logger.child({component: "routes.contacts"});

  router.get("/:accountId/contacts", async (req, res, next) => {
    try {
      const accountId = assertValidAccountId(req.params.accountId);
      const updatedSince = parseUpdatedSince(req.query.updatedSince);
      routeLogger.debug({accountId, query: req.query}, "Contacts list request");
      const payload: ContactListResponse = await accountManager.listContacts(accountId, {
        q: typeof req.query.q === "string" ? req.query.q : undefined,
        limit: parseLimit(req.query.limit),
        cursor: typeof req.query.cursor === "string" ? req.query.cursor : undefined,
        updatedSince
      });
      res.json(payload);
    } catch (error) {
      next(error);
    }
  });

  router.get("/:accountId/contacts/:jid", async (req, res, next) => {
    try {
      const accountId = assertValidAccountId(req.params.accountId);
      const jid = decodeURIComponent(req.params.jid);
      routeLogger.debug({accountId, jid}, "Contact fetch request");
      const payload: ContactResponse = await accountManager.getContactWithTags(accountId, jid);
      res.json(payload);
    } catch (error) {
      next(error);
    }
  });

  router.get("/:accountId/contacts/:jid/check", async (req, res, next) => {
    try {
      const accountId = assertValidAccountId(req.params.accountId);
      const jid = decodeURIComponent(req.params.jid);
      routeLogger.debug({accountId, jid}, "Contact existence check request");
      const payload: ContactCheckResponse = await accountManager.checkContactOnWhatsApp(accountId, jid);
      res.json(payload);
    } catch (error) {
      next(error);
    }
  });

  router.get("/:accountId/contacts/:jid/avatar", async (req, res, next) => {
    try {
      const accountId = assertValidAccountId(req.params.accountId);
      const jid = decodeURIComponent(req.params.jid);
      const quality = parseAvatarQuality(req.query.quality);
      routeLogger.debug({accountId, jid, quality}, "Contact avatar fetch request");
      const payload: ContactAvatarResponse = await accountManager.getContactAvatar(accountId, jid, quality);
      res.json(payload);
    } catch (error) {
      next(error);
    }
  });

  router.get("/:accountId/contacts/:jid/conversation", async (req, res, next) => {
    try {
      const accountId = assertValidAccountId(req.params.accountId);
      const jid = decodeURIComponent(req.params.jid);
      const limit = parseConversationLimit(req.query.limit);
      routeLogger.debug({accountId, jid, limit}, "Conversation fetch request");
      const payload: ConversationResponse = await accountManager.getConversation(accountId, jid, {limit});
      res.json(payload);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:accountId/contacts/:jid/messages", async (req, res, next) => {
    try {
      const accountId = assertValidAccountId(req.params.accountId);
      const jid = decodeURIComponent(req.params.jid);
      const body = parseSendTextMessageBody(req.body);
      routeLogger.info({accountId, jid}, "Send text message request");
      const payload: SendMessageResponse = {
        message: await accountManager.sendTextMessage(accountId, jid, body)
      };
      res.status(201).json(payload);
    } catch (error) {
      next(error);
    }
  });

  return router;
}

function parseUpdatedSince(value: unknown): string | undefined {
  if (typeof value === "undefined") {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new AppError(400, "BAD_REQUEST", "Query param 'updatedSince' must be an ISO date string");
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new AppError(400, "BAD_REQUEST", "Query param 'updatedSince' must be an ISO date string");
  }

  return date.toISOString();
}

function parseConversationLimit(value: unknown): number {
  return Math.min(parseLimit(value), 200);
}

function parseAvatarQuality(value: unknown): ContactAvatarQuality {
  if (typeof value === "undefined") {
    return "low";
  }

  if (value === "low" || value === "high") {
    return value;
  }

  throw new AppError(400, "BAD_REQUEST", "Query param 'quality' must be 'low' or 'high'");
}

function parseSendTextMessageBody(value: unknown): SendTextMessageRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AppError(400, "BAD_REQUEST", "Request body must be a JSON object");
  }

  const text = typeof (value as {text?: unknown}).text === "string" ? (value as {text: string}).text.trim() : "";
  if (!text) {
    throw new AppError(400, "BAD_REQUEST", "Field 'text' must be a non-empty string");
  }

  return {text};
}
