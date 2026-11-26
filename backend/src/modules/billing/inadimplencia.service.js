// Trava de inadimplência da mensalidade SaaS (CLÍNICA → IASO).
//
// POR QUE EXISTE: uma assinatura vencida continuava ATIVA no Asaas gerando uma
// cobrança nova por mês — no plano anual parcelado, por 12 meses — sem ninguém
// pagar (caso Dra Ariane Gonzaga, out/2026). O Faturamento interno acumulava
// receita que nunca ia entrar.
//
// Linha do tempo, contada do 1º vencimento (User.overdueSince):
//   dia 0   → webhook PAYMENT_OVERDUE: past_due + alerta (billing.service)
//   dia 10  → acesso bloqueia (access.js) + alerta (aqui)
//   dia 30  → assinatura excluída no Asaas (apaga as cobranças em aberto),
//             conta "suspended" (inerte, dados mantidos), mensalidades
//             pendentes rejeitadas no Faturamento + alerta (aqui)
//
// Roda 1×/dia. Idempotente: suspensa sai do filtro.

import { prisma } from "../../config/prisma.js";
import { asaas } from "./billing.service.js";
import { GRACE_DAYS, DIAS_ATE_CANCELAR } from "./access.js";
import { alertarInterno, nomeCliente } from "./alertaInterno.service.js";

const DIA_MS = 86_400_000;

function iasoKey() {
  const key = process.env.ASAAS_API_KEY;
  if (!key) throw new Error("ASAAS_API_KEY (conta Iaso) não configurada.");
  return key;
}

function hojeBR() {
  return new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

// Suspende a conta e encerra a cobrança. Usada pelo cron e reaproveitável por
// uma rota admin. Ordem importa: marca "suspended" ANTES de excluir no Asaas,
// porque a exclusão dispara PAYMENT_DELETED e o webhook só respeita a
// suspensão se ela já estiver gravada.
export async function suspenderPorInadimplencia(user, { motivo = "inadimplência" } = {}) {
  await prisma.user.update({
    where: { id: user.id },
    data: { subscriptionStatus: "suspended", overdueSince: user.overdueSince ?? new Date() },
  });

  let asaasOk = true;
  let asaasErro = null;
  if (user.asaasSubscriptionId) {
    try {
      await asaas("DELETE", `/subscriptions/${user.asaasSubscriptionId}`, null, iasoKey());
    } catch (e) {
      // Falhou: confere se ela já estava excluída (objetivo cumprido).
      const jaExcluida = await asaas("GET", `/subscriptions/${user.asaasSubscriptionId}`, null, iasoKey())
        .then((s) => s?.deleted === true)
        .catch(() => false);
      if (!jaExcluida) {
        asaasOk = false;
        asaasErro = e.message;
      }
    }
  }

  const nota = `Cancelado em ${hojeBR()}: ${motivo}; assinatura ${user.asaasSubscriptionId ?? "(nenhuma)"} excluída no Asaas.`;
  const pendentes = await prisma.adminFinancialEntry.findMany({
    where: { clinicId: user.id, type: "receita", status: "pendente" },
    select: { id: true, notes: true },
  });
  for (const p of pendentes) {
    await prisma.adminFinancialEntry.update({
      where: { id: p.id },
      data: { status: "rejeitado", notes: p.notes ? `${p.notes}\n${nota}` : nota },
    });
  }

  await alertarInterno({
    titulo: asaasOk ? "Assinatura cancelada" : "FALHA ao cancelar assinatura",
    cliente: nomeCliente(user),
    detalhe: asaasOk
      ? `Conta suspensa por ${motivo} (dados mantidos). Cobranças em aberto excluídas no Asaas; ${pendentes.length} lançamento(s) pendente(s) cancelado(s) no Faturamento.`
      : `Conta suspensa, mas o Asaas recusou excluir ${user.asaasSubscriptionId} (${asaasErro}). Exclua a assinatura à mão no painel do Asaas.`,
  });

  return { asaasOk, lancamentosCancelados: pendentes.length };
}

export async function runInadimplencia() {
  const agora = Date.now();
  const atrasados = await prisma.user.findMany({
    where: { role: "PROFESSIONAL", subscriptionStatus: "past_due", overdueSince: { not: null } },
    select: {
      id: true, name: true, email: true, clinicName: true,
      asaasSubscriptionId: true, overdueSince: true,
    },
  });

  const resultado = { bloqueados: 0, suspensos: 0 };
  for (const u of atrasados) {
    const dias = Math.floor((agora - new Date(u.overdueSince).getTime()) / DIA_MS);

    if (dias >= DIAS_ATE_CANCELAR) {
      await suspenderPorInadimplencia(u, { motivo: `${dias} dias de inadimplência` });
      resultado.suspensos++;
    } else if (dias === GRACE_DAYS) {
      await alertarInterno({
        titulo: "Acesso bloqueado",
        cliente: nomeCliente(u),
        detalhe: `${dias} dias sem pagar a mensalidade. Se não regularizar, a assinatura é cancelada automaticamente em ${DIAS_ATE_CANCELAR - dias} dias.`,
      });
      resultado.bloqueados++;
    }
  }

  console.log(`[inadimplencia] ${atrasados.length} em atraso · ${resultado.bloqueados} bloqueio(s) avisado(s) · ${resultado.suspensos} suspensa(s).`);
  return resultado;
}
