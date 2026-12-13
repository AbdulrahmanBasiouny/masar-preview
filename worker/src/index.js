// index.js — Worker fetch entry + router for all /api/* routes.
// JSON in/out. 404 for unknown routes. Prices come from the single source
// of truth, assets/data/programs.json, imported here and passed to handlers
// (handlers never hardcode prices).
import programsData from "../../assets/data/programs.json" with { type: "json" };
import { handleRegister, handleLead } from "./register.js";
import {
  handleAuthChangePassword,
  handleAuthForgot,
  handleAuthLogin,
  handleAuthLogout,
  handleAuthMe,
  handleAuthRegister,
  handleAuthReset,
  handleMeDashboard,
  handleMeEnrolments,
  handleMeOrders,
  handleMeProfileUpdate,
  handleMeRegistrations,
} from "./auth.js";
import { handlePayCreate, handlePayWebhook } from "./pay.js";
import { handleReconcile } from "./reconcile.js";
import { handleRefund } from "./refunds.js";
import { handleGrant, handleRevoke } from "./grants.js";
import { handleCrmRetry } from "./crm-outbox.js";
import { errorResponse, jsonResponse } from "./util.js";

const routes = [
  ["POST", "/api/register", (req, env) => handleRegister(req, env, programsData)],
  ["POST", "/api/lead", (req, env) => handleLead(req, env, programsData)],
  ["POST", "/api/auth/register", (req, env) => handleAuthRegister(req, env)],
  ["POST", "/api/auth/login", (req, env) => handleAuthLogin(req, env)],
  ["POST", "/api/auth/logout", (req, env) => handleAuthLogout(req, env)],
  ["POST", "/api/auth/change-password", (req, env) => handleAuthChangePassword(req, env)],
  ["GET", "/api/auth/me", (req, env) => handleAuthMe(req, env)],
  ["POST", "/api/auth/forgot", (req, env) => handleAuthForgot(req, env)],
  ["POST", "/api/auth/reset", (req, env) => handleAuthReset(req, env)],
  ["GET", "/api/me/dashboard", (req, env) => handleMeDashboard(req, env)],
  ["POST", "/api/me/profile", (req, env) => handleMeProfileUpdate(req, env)],
  ["GET", "/api/me/registrations", (req, env) => handleMeRegistrations(req, env)],
  ["GET", "/api/me/orders", (req, env) => handleMeOrders(req, env)],
  ["GET", "/api/me/enrolments", (req, env) => handleMeEnrolments(req, env)],
  ["POST", "/api/pay/create", (req, env) => handlePayCreate(req, env, programsData)],
  ["POST", "/api/admin/reconcile", (req, env) => handleReconcile(req, env, programsData)],
  ["POST", "/api/admin/refund", (req, env) => handleRefund(req, env)],
  ["POST", "/api/admin/grant", (req, env) => handleGrant(req, env, programsData)],
  ["POST", "/api/admin/revoke", (req, env) => handleRevoke(req, env)],
  ["POST", "/api/admin/crm-retry", (req, env) => handleCrmRetry(req, env)],
  [
    "POST",
    "/api/pay/webhook",
    async (req, env) => {
      const rawBody = await req.text();
      return handlePayWebhook(req, env, programsData, { rawBody });
    },
  ],
];

export default {
  async fetch(request, env, _ctx) {
    try {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/api/health") {
        return jsonResponse({ ok: true });
      }
      for (const [method, path, handler] of routes) {
        if (request.method === method && url.pathname === path) {
          return await handler(request, env);
        }
      }
      return errorResponse(404, "not_found", `unknown route: ${request.method} ${url.pathname}`);
    } catch (e) {
      const status = e.status || 500;
      return errorResponse(status, status === 500 ? "internal_error" : e.message || "error");
    }
  },
};
