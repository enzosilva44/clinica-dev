// Regra única de acesso por situação de pagamento da assinatura SaaS.
// Usada pelo middleware (bloqueio) e pelo publicUser (frontend mostra aviso/tela).
//
// Fluxo: trialing/active → acesso normal. Ao vencer, o webhook grava
// overdueSince e status=past_due. A clínica ainda acessa por GRACE_DAYS dias
// (com aviso). Passado esse prazo, o acesso é bloqueado até regularizar.

export const GRACE_DAYS = 10; // dias de carência após o vencimento antes de bloquear
// Dias de atraso (contados do 1º vencimento) até o cancelamento automático da
// assinatura no Asaas — encerra a geração de cobranças que nunca serão pagas.
export const DIAS_ATE_CANCELAR = 30;

// Retorna o estado de acesso derivado do user.
//   state:      "ok" | "grace" | "blocked" | "pending_payment"
//   daysLeft:   dias restantes de carência (só em "grace")
//   overdue:    boolean — há atraso em aberto (grace OU blocked)
export function accessState(user) {
  const status = user?.subscriptionStatus;
  const overdueSince = user?.overdueSince ? new Date(user.overdueSince) : null;

  // Contratação direta (sem trial): a conta existe mas o acesso só abre quando
  // o Asaas confirma o pagamento. Diferente de "blocked" — não é inadimplência,
  // é uma compra ainda não paga — então tem estado próprio e vem antes de
  // qualquer checagem de atraso.
  if (status === "pending_payment") {
    return { state: "pending_payment", daysLeft: null, overdue: false };
  }

  // Suspensa: a assinatura foi cancelada por inadimplência (ou à mão, para uma
  // conta de teste). Bloqueia sempre, com ou sem data de atraso — os dados
  // ficam guardados, mas a conta não age: sem login útil, sem automação.
  if (status === "suspended") {
    return { state: "blocked", daysLeft: 0, overdue: true };
  }

  // Sem atraso registrado: acesso liberado (trialing, active, sem assinatura, ADMIN…).
  if (!overdueSince || status !== "past_due") {
    return { state: "ok", daysLeft: null, overdue: false };
  }

  const msPerDay = 86_400_000;
  const elapsed = Math.floor((Date.now() - overdueSince.getTime()) / msPerDay);
  const daysLeft = GRACE_DAYS - elapsed;

  if (daysLeft > 0) return { state: "grace", daysLeft, overdue: true };
  return { state: "blocked", daysLeft: 0, overdue: true };
}

// A conta pode AGIR sozinha (automações, avisos, reação a respostas de
// paciente)? Só quando o acesso está liberado ou em carência. Bloqueada,
// suspensa ou com contratação não paga: fica inerte.
export function contaPodeAgir(user) {
  const { state } = accessState(user);
  return state === "ok" || state === "grace";
}
