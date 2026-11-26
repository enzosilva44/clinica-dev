// Trava de inadimplência: conta suspensa fica inerte, webhook de exclusão não
// a reabre, e o cron cancela aos 30 dias. Prisma, Asaas e WhatsApp mockados.
import test from "node:test";
import assert from "node:assert/strict";

const DIA = 86_400_000;
const calls = [];
let usuarios = [];
let atual = null;

const prismaMock = {
  user: {
    findFirst: async () => atual,
    findMany: async ({ where }) => (where?.role === "ADMIN" ? [{ id: "admin-1" }] : usuarios),
    update: async ({ where, data }) => { calls.push(["user.update", where.id, data.subscriptionStatus]); return {}; },
    updateMany: async ({ data }) => { calls.push(["user.updateMany", data.subscriptionStatus]); return { count: 1 }; },
    findUnique: async () => null,
  },
  adminFinancialEntry: {
    findMany: async () => [{ id: "fin-1", notes: null }],
    findFirst: async () => null,
    create: async () => ({}),
    update: async ({ where, data }) => { calls.push(["fin.update", where.id, data.status]); return {}; },
  },
  adminNotification: { create: async ({ data }) => { calls.push(["painel", data.content]); return {}; } },
};

test.mock.module("../../config/prisma.js", { namedExports: { prisma: prismaMock } });
test.mock.module("../whatsapp/whatsapp.provider.js", {
  namedExports: {
    sendWhatsAppTemplate: async (to, name, params) => { calls.push(["whatsapp", to, name, params[0]]); return {}; },
    sendWhatsAppMessage: async () => ({}),
  },
});

process.env.ASAAS_API_KEY = "teste";
const fetchOriginal = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  calls.push(["asaas", opts?.method, String(url).replace(/^.*\/v3/, "")]);
  return { ok: true, text: async () => JSON.stringify({ deleted: true }) };
};
test.after(() => { globalThis.fetch = fetchOriginal; });

const { accessState, contaPodeAgir } = await import("./access.js");
const { runInadimplencia } = await import("./inadimplencia.service.js");
const { handleWebhook } = await import("./billing.service.js");

function reset() { calls.length = 0; usuarios = []; atual = null; }
const atrasado = (dias) => ({
  id: "u1", name: "Dra Teste", email: "t@t.com", clinicName: null,
  asaasSubscriptionId: "sub_x", overdueSince: new Date(Date.now() - dias * DIA - 3600_000),
});

test("suspended bloqueia mesmo sem overdueSince (conta de teste)", () => {
  assert.equal(accessState({ subscriptionStatus: "suspended", overdueSince: null }).state, "blocked");
  assert.equal(contaPodeAgir({ subscriptionStatus: "suspended" }), false);
});

test("carência ainda age; bloqueada e pagamento pendente não", () => {
  const ha = (d) => new Date(Date.now() - d * DIA);
  assert.equal(contaPodeAgir({ subscriptionStatus: "past_due", overdueSince: ha(3) }), true);
  assert.equal(contaPodeAgir({ subscriptionStatus: "past_due", overdueSince: ha(11) }), false);
  assert.equal(contaPodeAgir({ subscriptionStatus: "pending_payment" }), false);
  assert.equal(contaPodeAgir({ subscriptionStatus: "active" }), true);
  assert.equal(contaPodeAgir(null), true); // ADMIN/sem assinatura
});

test("PAYMENT_DELETED não reabre conta suspensa", async () => {
  reset();
  atual = { id: "u1", subscriptionStatus: "suspended", overdueSince: new Date() };
  await handleWebhook({ event: "PAYMENT_DELETED", payment: { id: "pay_1", subscription: "sub_x" } });
  assert.ok(!calls.some((c) => c[0] === "user.updateMany"), "não deveria gravar status");
});

test("pagamento reabre conta suspensa", async () => {
  reset();
  atual = { id: "u1", subscriptionStatus: "suspended", overdueSince: new Date() };
  await handleWebhook({ event: "PAYMENT_RECEIVED", payment: { id: "pay_1", subscription: "sub_x" } });
  assert.deepEqual(calls.find((c) => c[0] === "user.updateMany"), ["user.updateMany", "active"]);
});

test("mensalidade vencida avisa no WhatsApp do responsável", async () => {
  reset();
  atual = { id: "u1", name: "Dra Teste", email: "t@t.com", subscriptionStatus: "trialing", overdueSince: null };
  await handleWebhook({ event: "PAYMENT_OVERDUE", payment: { id: "pay_1", subscription: "sub_x", value: 89.1, dueDate: "2026-10-15" } });
  const wpp = calls.find((c) => c[0] === "whatsapp");
  assert.deepEqual(wpp, ["whatsapp", "5516993427085", "alerta_interno_iaso", "Mensalidade vencida"]);
});

test("dia 10: só avisa o bloqueio, não cancela", async () => {
  reset();
  usuarios = [atrasado(10)];
  const r = await runInadimplencia();
  assert.equal(r.bloqueados, 1);
  assert.equal(r.suspensos, 0);
  assert.ok(!calls.some((c) => c[0] === "asaas"));
});

test("dia 15: silêncio", async () => {
  reset();
  usuarios = [atrasado(15)];
  const r = await runInadimplencia();
  assert.deepEqual(r, { bloqueados: 0, suspensos: 0 });
  assert.ok(!calls.some((c) => c[0] === "whatsapp"));
});

test("dia 30: suspende ANTES de excluir no Asaas, rejeita pendências e avisa", async () => {
  reset();
  usuarios = [atrasado(30)];
  const r = await runInadimplencia();
  assert.equal(r.suspensos, 1);
  const iSusp = calls.findIndex((c) => c[0] === "user.update" && c[2] === "suspended");
  const iDel = calls.findIndex((c) => c[0] === "asaas" && c[1] === "DELETE" && c[2] === "/subscriptions/sub_x");
  assert.ok(iSusp >= 0 && iDel > iSusp, "suspende primeiro, depois exclui");
  assert.ok(calls.some((c) => c[0] === "fin.update" && c[2] === "rejeitado"));
  assert.ok(calls.some((c) => c[0] === "whatsapp" && c[3] === "Assinatura cancelada"));
});
