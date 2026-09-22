import { Router } from "express";
import { authMiddleware } from "../../middlewares/auth.middleware.js";
import {
  listTickets,
  getTicket,
  markTicketRead,
  claimTicket,
  transferTicket,
  resolveTicket,
  reopenTicket,
  addInternalNote,
  replyToContact,
  ensureDepartments,
  startSupportConversation,
  getConversationWindow,
} from "./support.service.js";
import { OUTREACH_TEMPLATES } from "./support.templates.js";
import { prisma } from "../../config/prisma.js";

// Central de atendimento da própria IASO. Consumido pelo admin-app (gateway),
// nunca pelo app das clínicas — quem atende aqui é a equipe interna.
const router = Router();
router.use(authMiddleware);

// Convivem dois formatos de token no projeto: auth.controller assina `id` e
// auth.service assina `userId`. Ler só um deixaria metade dos logins sem ator.
function actorId(req) {
  return req.user?.id ?? req.user?.userId ?? null;
}

// Filas por status: alimenta os contadores da coluna da esquerda numa só ida.
// Também agrupa por departamento × status, para responder "o que passou pelo
// Comercial" — inclusive o que já foi resolvido, que é o histórico do setor.
router.get("/overview", async (_req, res, next) => {
  try {
    const [porStatus, porDept, departments] = await Promise.all([
      prisma.supportTicket.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.supportTicket.groupBy({ by: ["departmentId", "status"], _count: { _all: true } }),
      ensureDepartments(),
    ]);

    const counts = porStatus.reduce((acc, g) => ({ ...acc, [g.status]: g._count._all }), {});

    // { [departmentId]: { total, abertos, resolvidos, porStatus: {...} } }
    // `abertos` = tudo que ainda pede ação; resolvido/encerrado saem da conta.
    const byDepartment = {};
    for (const g of porDept) {
      const key = g.departmentId ?? "sem_departamento"; // triagem ainda não tem setor
      const n = g._count._all;
      const atual = byDepartment[key] ?? { total: 0, abertos: 0, resolvidos: 0, porStatus: {} };
      atual.total += n;
      atual.porStatus[g.status] = (atual.porStatus[g.status] ?? 0) + n;
      if (g.status === "resolvido" || g.status === "encerrado") atual.resolvidos += n;
      else atual.abertos += n;
      byDepartment[key] = atual;
    }

    return res.json({ counts, byDepartment, departments });
  } catch (err) {
    return next(err);
  }
});

router.get("/departments", async (_req, res, next) => {
  try {
    return res.json(await ensureDepartments());
  } catch (err) {
    return next(err);
  }
});

// Modelos que a Central pode usar para iniciar conversa. A tela monta o
// formulário a partir daqui (rótulo + campos), então acrescentar um template no
// catálogo já o faz aparecer para o atendente, sem mexer no front.
router.get("/templates", (_req, res) => {
  return res.json(OUTREACH_TEMPLATES);
});

// Nova conversa: nós procurando o cliente. Só template — a janela de 24h está
// fechada por definição para quem nunca nos escreveu.
router.post("/conversations", async (req, res, next) => {
  try {
    const { phone, waName, templateName, values, departmentKey } = req.body ?? {};
    const result = await startSupportConversation({
      phone, waName, templateName, values, departmentKey, authorId: actorId(req),
    });

    // Já existe conversa viva com esse contato: 409 com o ticket, para a tela
    // levar o atendente até lá em vez de criar uma paralela.
    if (!result.ok) {
      return res.status(409).json({
        error: "Já existe uma conversa aberta com este contato.",
        ...result,
      });
    }
    return res.status(201).json(result);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// Estado da janela de 24h — a tela consulta ao abrir a conversa e ao voltar do
// background, porque a janela fecha sozinha com o tempo passando.
router.get("/tickets/:id/window", async (req, res, next) => {
  try {
    return res.json(await getConversationWindow(req.params.id));
  } catch (err) {
    return next(err);
  }
});

router.get("/tickets", async (req, res, next) => {
  try {
    const { status, departmentId, assigneeId, page, limit } = req.query;
    return res.json(await listTickets({ status, departmentId, assigneeId, page, limit }));
  } catch (err) {
    return next(err);
  }
});

router.get("/tickets/:id", async (req, res, next) => {
  try {
    const ticket = await getTicket(req.params.id);
    if (!ticket) return res.status(404).json({ error: "Chamado não encontrado." });
    return res.json(ticket);
  } catch (err) {
    return next(err);
  }
});

router.post("/tickets/:id/read", async (req, res, next) => {
  try {
    return res.json(await markTicketRead(req.params.id));
  } catch (err) {
    return next(err);
  }
});

// Disputa de atribuição é resolvida no service (updateMany atômico): aqui só
// traduzimos o "alguém chegou antes" em 409, que a tela mostra como aviso.
router.post("/tickets/:id/claim", async (req, res, next) => {
  try {
    const result = await claimTicket(req.params.id, actorId(req));
    if (!result.ok) {
      return res.status(409).json({ error: "Outro atendente assumiu este chamado primeiro.", ...result });
    }
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.post("/tickets/:id/transfer", async (req, res, next) => {
  try {
    const { toUserId, toDeptId, note } = req.body ?? {};
    const result = await transferTicket({
      ticketId: req.params.id,
      toUserId,
      toDeptId,
      actorId: actorId(req),
      note,
    });
    if (!result.ok) return res.status(404).json({ error: "Chamado não encontrado." });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.post("/tickets/:id/resolve", async (req, res, next) => {
  try {
    const { reason } = req.body ?? {};
    return res.json(await resolveTicket({ ticketId: req.params.id, actorId: actorId(req), reason }));
  } catch (err) {
    return next(err);
  }
});

router.post("/tickets/:id/reopen", async (req, res, next) => {
  try {
    return res.json(await reopenTicket({ ticketId: req.params.id, actorId: actorId(req) }));
  } catch (err) {
    return next(err);
  }
});

// Nota interna nunca sai para a Meta — é o que a equipe escreve para si mesma.
// Por isso funciona mesmo sem o número de suporte registrado na Cloud API.
// Resposta do atendente ao cliente, pelo número da central.
// Erro da Meta (fora da janela de 24h, por exemplo) volta como 400 com a
// mensagem dela — o atendente precisa saber o motivo, não só que falhou.
router.post("/tickets/:id/reply", async (req, res, next) => {
  try {
    const text = (req.body?.text ?? "").trim();
    if (!text) return res.status(400).json({ error: "Escreva a mensagem antes de enviar." });
    const message = await replyToContact({
      ticketId: req.params.id, text, authorId: actorId(req),
    });
    return res.json(message);
  } catch (err) {
    // Janela fechada não é erro de digitação: a tela precisa reagir bloqueando
    // a caixa e oferecendo template, então vai em 403 com o estado da janela.
    if (err.code === "window_closed") {
      return res.status(403).json({ error: err.message, code: err.code, window: err.window });
    }
    return res.status(400).json({ error: err.message });
  }
});

router.post("/tickets/:id/notes", async (req, res, next) => {
  try {
    const text = (req.body?.text ?? "").trim();
    if (!text) return res.status(400).json({ error: "Escreva a nota antes de salvar." });
    return res.json(await addInternalNote({ ticketId: req.params.id, text, authorId: actorId(req) }));
  } catch (err) {
    return next(err);
  }
});

// Anexo de uma mensagem. O bucket é privado e a imagem não pode virar link
// público: esta rota entrega o arquivo pelo backend, exigindo o login do
// atendente (authMiddleware, aplicado no topo do router) a cada acesso.
//
// A chave do S3 vem do BANCO, nunca da URL — o cliente manda só o id da
// mensagem. Sem isso, trocar o parâmetro à mão viraria leitura livre do bucket.
router.get("/messages/:id/media", async (req, res, next) => {
  try {
    const msg = await prisma.supportMessage.findUnique({
      where: { id: req.params.id },
      select: { mediaUrl: true, mediaMimeType: true, mediaFilename: true },
    });
    if (!msg?.mediaUrl) return res.status(404).json({ error: "Anexo não encontrado." });

    const { getFile } = await import("../../providers/storage/index.js");
    const buffer = await getFile(msg.mediaUrl);

    const mime = msg.mediaMimeType || "application/octet-stream";
    res.setHeader("Content-Type", mime);
    res.setHeader("Content-Length", buffer.length);
    // Cache no navegador do atendente: o anexo é imutável, então cada imagem
    // trafega uma vez por pessoa em vez de a cada render. `private` impede
    // qualquer proxy compartilhado de guardar conteúdo de cliente.
    res.setHeader("Cache-Control", "private, max-age=86400, immutable");

    // Imagem, áudio e vídeo tocam na página; documento baixa com o nome certo.
    const inline = /^(image|audio|video)\//.test(mime);
    const nome = (msg.mediaFilename || "anexo").replace(/["\\]/g, "");
    res.setHeader(
      "Content-Disposition",
      `${inline ? "inline" : "attachment"}; filename="${nome}"`
    );

    return res.send(buffer);
  } catch (err) {
    return next(err);
  }
});

export default router;
