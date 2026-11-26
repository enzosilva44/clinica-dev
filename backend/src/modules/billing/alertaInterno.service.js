// Alerta interno da IASO: avisa o responsável (WhatsApp) e os ADMINs (painel)
// sobre eventos de cobrança que pedem atenção — mensalidade vencida, conta
// bloqueada, assinatura cancelada por inadimplência, trial sem cobrança.
//
// O WhatsApp usa o template UTILITY `alerta_interno_iaso` (a Meta só deixa a
// empresa iniciar conversa por template aprovado). Até o template ser aprovado
// o envio falha e o alerta fica só no painel + log — nada se perde.
//
// Nunca lança: alerta que falha não pode derrubar webhook nem cron.

import { prisma } from "../../config/prisma.js";
import { sendWhatsAppTemplate } from "../whatsapp/whatsapp.provider.js";

export const ALERTA_TEMPLATE = "alerta_interno_iaso";

function destino() {
  return (process.env.ADMIN_ALERT_WHATSAPP || "5516993427085").replace(/\D/g, "");
}

// A Meta recusa parâmetro com quebra de linha, tab ou 4+ espaços seguidos.
function limpa(texto, max = 300) {
  return String(texto ?? "-")
    .replace(/[\r\n\t]+/g, " · ")
    .replace(/ {4,}/g, "   ")
    .trim()
    .slice(0, max) || "-";
}

// titulo: o que aconteceu ("Mensalidade vencida")
// cliente: quem ("Dra Ariane Gonzaga (email)")
// detalhe: números e próximo passo ("R$ 89,10 venceu em 15/10…")
export async function alertarInterno({ titulo, cliente, detalhe }) {
  const t = limpa(titulo, 80);
  const c = limpa(cliente, 120);
  const d = limpa(detalhe, 400);
  console.log(`[alerta] ${t} — ${c} — ${d}`);

  try {
    await sendWhatsAppTemplate(destino(), ALERTA_TEMPLATE, [t, c, d], { language: "pt_BR" });
  } catch (e) {
    console.error(`[alerta] WhatsApp falhou (${e.message}) — fica só no painel.`);
  }

  try {
    const admins = await prisma.user.findMany({ where: { role: "ADMIN" }, select: { id: true } });
    await Promise.all(
      admins.map((a) =>
        prisma.adminNotification.create({
          data: { userId: a.id, content: `${t} — ${c}: ${d}`, author: "Sistema (cobrança)" },
        })
      )
    );
  } catch (e) {
    console.error("[alerta] painel falhou:", e.message);
  }
}

export function nomeCliente(u) {
  return `${u.clinicName || u.name} (${u.email})`;
}
