import cron from "node-cron";
import { runBirthdayCron, runReminderCron } from "./automation.service.js";
import { cleanupExpiredDemos } from "../auth/demoCleanup.service.js";
import { syncWhatsappCost } from "../whatsapp/whatsappCost.service.js";
import { reconcileTrials } from "../billing/trialReconcile.service.js";
import { runInadimplencia } from "../billing/inadimplencia.service.js";

// A EC2 fica desligada das 23h59 às 07h00 (Brasília) e roda em UTC. Sem fuso
// explícito, os diários caíam nessa janela e nunca executavam. Por isso os três
// rodam às 07h30 de Brasília, com o servidor e o banco já no ar.
const DIARIO = "30 7 * * *";
const FUSO = { timezone: "America/Sao_Paulo" };

export function startAutomationCrons() {
  // Todo dia às 07h30 — mensagens de aniversário
  cron.schedule(DIARIO, async () => {
    console.log("[Cron] Running birthday automation…");
    try { await runBirthdayCron(); }
    catch (e) { console.error("[Cron] birthday error:", e.message); }
  }, FUSO);

  // Every 30 minutes — appointment reminders
  cron.schedule("*/30 * * * *", async () => {
    console.log("[Cron] Running reminder automation…");
    try { await runReminderCron(); }
    catch (e) { console.error("[Cron] reminder error:", e.message); }
  });

  // Every hour — remove expired demo accounts (TTL 48h)
  cron.schedule("15 * * * *", async () => {
    console.log("[Cron] Cleaning expired demo accounts…");
    try { await cleanupExpiredDemos(); }
    catch (e) { console.error("[Cron] demo cleanup error:", e.message); }
  });

  // Todo dia às 07h30 — espelha o custo do WhatsApp cobrado pela Meta.
  // O dado do dia anterior já fechou. Falha aqui NÃO afeta envio: o painel só
  // fica desatualizado, e a próxima rodada regrava a janela inteira.
  cron.schedule(DIARIO, async () => {
    console.log("[Cron] Sincronizando custo do WhatsApp (Meta)…");
    try {
      const r = await syncWhatsappCost({ forcar: true });
      console.log(`[Cron] custo WhatsApp: ${r.linhas} linha(s) atualizada(s).`);
    } catch (e) { console.error("[Cron] whatsapp cost error:", e.message); }
  }, FUSO);

  // Todo dia às 07h30 — confere se os trials vencidos viraram cobrança de fato.
  // Sem isso um trial que o Asaas não cobrou fica "trialing" para sempre e a
  // clínica usa o sistema de graça sem que ninguém perceba. O job só alerta;
  // não bloqueia acesso nem cobra ninguém por conta própria.
  cron.schedule(DIARIO, async () => {
    console.log("[Cron] Reconciliando trials vencidos…");
    try { await reconcileTrials(); }
    catch (e) { console.error("[Cron] trial reconcile error:", e.message); }
  }, FUSO);

  // Todo dia às 07h30 — trava de inadimplência: avisa no bloqueio (dia 10) e,
  // aos 30 dias de atraso, exclui a assinatura no Asaas e suspende a conta.
  cron.schedule(DIARIO, async () => {
    console.log("[Cron] Trava de inadimplência…");
    try { await runInadimplencia(); }
    catch (e) { console.error("[Cron] inadimplencia error:", e.message); }
  }, FUSO);

  console.log("[Cron] Automation crons scheduled.");
}
