import {Router} from "express";
import type {Logger} from "pino";
import type {AccountManagerPort} from "../services/accountManager.js";
import type {AccountResponse, AccountsListResponse, SyncResponse} from "../types/api.js";
import {assertValidAccountId} from "../utils/accountId.js";

interface AccountsRouterDeps {
  accountManager: AccountManagerPort;
  logger: Logger;
}

export function createAccountsRouter({accountManager, logger}: AccountsRouterDeps): Router {
  const router = Router();
  const routeLogger = logger.child({component: "routes.accounts"});

  router.get("/", async (_req, res, next) => {
    try {
      const items = await accountManager.listAccounts();
      const payload: AccountsListResponse = {items};
      res.json(payload);
    } catch (error) {
      next(error);
    }
  });

  router.put("/:accountId", async (req, res, next) => {
    try {
      const accountId = assertValidAccountId(req.params.accountId);
      routeLogger.debug({accountId}, "Ensuring account");
      const account = await accountManager.ensureAccount(accountId);
      const payload: AccountResponse = {account};
      res.json(payload);
    } catch (error) {
      next(error);
    }
  });

  router.get("/:accountId/status", async (req, res, next) => {
    try {
      const accountId = assertValidAccountId(req.params.accountId);
      const account = await accountManager.getStatus(accountId);
      const payload: AccountResponse = {account};
      res.json(payload);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:accountId/connect", async (req, res, next) => {
    try {
      const accountId = assertValidAccountId(req.params.accountId);
      routeLogger.info({accountId}, "Connect request");
      const account = await accountManager.connect(accountId);
      const payload: AccountResponse = {account};
      res.json(payload);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:accountId/disconnect", async (req, res, next) => {
    try {
      const accountId = assertValidAccountId(req.params.accountId);
      routeLogger.info({accountId}, "Disconnect request");
      const account = await accountManager.disconnect(accountId);
      const payload: AccountResponse = {account};
      res.json(payload);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:accountId/logout", async (req, res, next) => {
    try {
      const accountId = assertValidAccountId(req.params.accountId);
      routeLogger.info({accountId}, "Logout request");
      const account = await accountManager.logout(accountId);
      const payload: AccountResponse = {account};
      res.json(payload);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:accountId/clear_data", async (req, res, next) => {
    try {
      const accountId = assertValidAccountId(req.params.accountId);
      routeLogger.info({accountId}, "Clear account data request");
      const account = await accountManager.clearData(accountId);
      const payload: AccountResponse = {account};
      res.json(payload);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:accountId/sync", async (req, res, next) => {
    try {
      const accountId = assertValidAccountId(req.params.accountId);
      routeLogger.info({accountId}, "Sync request");
      const result = await accountManager.syncContacts(accountId);
      const payload: SyncResponse = {sync: result.sync, account: result.account};
      res.status(result.httpStatus).json(payload);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
