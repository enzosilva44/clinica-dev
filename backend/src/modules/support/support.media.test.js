// Anexo recebido pela central: o que a Meta manda no webhook é só um id, e a
// tela mostrava "[image]" porque ninguém lia esse id. Estes testes fixam as
// duas decisões que sustentam a correção: reconhecer o anexo em qualquer um dos
// tipos que o WhatsApp entrega, e nunca descartar a legenda que veio junto.
import test from "node:test";
import assert from "node:assert/strict";

import { extractMediaRef, extensionForMime } from "../whatsapp/whatsapp.media.js";
import { previewForKind } from "./support.service.js";

// ─── extractMediaRef ─────────────────────────────────────────────────────────

test("reconhece imagem e devolve id, mime e legenda", () => {
  const ref = extractMediaRef({
    type: "image",
    image: { id: "MEDIA_1", mime_type: "image/jpeg", caption: "o boleto não abriu" },
  });
  assert.equal(ref.mediaId, "MEDIA_1");
  assert.equal(ref.mimeType, "image/jpeg");
  assert.equal(ref.caption, "o boleto não abriu");
  assert.equal(ref.type, "image");
});

test("documento carrega o nome do arquivo (os outros tipos não têm)", () => {
  const ref = extractMediaRef({
    type: "document",
    document: { id: "M2", mime_type: "application/pdf", filename: "contrato.pdf" },
  });
  assert.equal(ref.filename, "contrato.pdf");
  assert.equal(ref.type, "document");
});

test("áudio e vídeo também são anexos", () => {
  const audio = extractMediaRef({ type: "audio", audio: { id: "M3", mime_type: "audio/ogg" } });
  const video = extractMediaRef({ type: "video", video: { id: "M4", mime_type: "video/mp4" } });
  assert.equal(audio.mediaId, "M3");
  assert.equal(video.mediaId, "M4");
});

// Figurinha é imagem na hora de exibir: sem isto cairia no fallback e voltaria
// a aparecer como "[sticker]" na conversa.
test("sticker é tratado como imagem", () => {
  const ref = extractMediaRef({ type: "sticker", sticker: { id: "M5", mime_type: "image/webp" } });
  assert.equal(ref.type, "image");
});

test("mensagem de texto não tem anexo", () => {
  assert.equal(extractMediaRef({ type: "text", text: { body: "oi" } }), null);
});

test("mensagem de botão não tem anexo", () => {
  assert.equal(extractMediaRef({ type: "button", button: { text: "1" } }), null);
});

// A Meta reenvia eventos e nem todo payload vem completo; sem id não há o que
// baixar, e tratar isso como anexo quebraria o download.
test("nó de mídia sem id não vira anexo", () => {
  assert.equal(extractMediaRef({ type: "image", image: { mime_type: "image/jpeg" } }), null);
});

test("mensagem indefinida não explode", () => {
  assert.equal(extractMediaRef(null), null);
  assert.equal(extractMediaRef(undefined), null);
});

// ─── extensionForMime ────────────────────────────────────────────────────────

test("deriva a extensão a partir do mime", () => {
  assert.equal(extensionForMime("image/jpeg"), ".jpg");
  assert.equal(extensionForMime("application/pdf"), ".pdf");
  assert.equal(extensionForMime("video/mp4"), ".mp4");
});

// O WhatsApp manda áudio como "audio/ogg; codecs=opus" — ignorar o parâmetro
// é o que impede o arquivo de ir para o S3 sem extensão.
test("ignora o parâmetro do mime (codecs, charset)", () => {
  assert.equal(extensionForMime("audio/ogg; codecs=opus"), ".ogg");
  assert.equal(extensionForMime("text/plain; charset=utf-8"), ".txt");
});

test("mime desconhecido ou ausente não inventa extensão", () => {
  assert.equal(extensionForMime("application/x-coisa"), "");
  assert.equal(extensionForMime(null), "");
});

// ─── previewForKind ──────────────────────────────────────────────────────────
// É o que o atendente lê na lista de conversas antes de abrir o ticket.

test("resume cada tipo de anexo em linguagem de gente", () => {
  assert.equal(previewForKind("image"), "📷 Foto");
  assert.equal(previewForKind("document"), "📄 Documento");
  assert.equal(previewForKind("audio"), "🎤 Áudio");
  assert.equal(previewForKind("video"), "🎬 Vídeo");
});

test("nome do arquivo vence o rótulo genérico quando existe", () => {
  assert.equal(previewForKind("document", { filename: "contrato.pdf" }), "📎 contrato.pdf");
});

test("tipo desconhecido ainda é identificável", () => {
  assert.equal(previewForKind("location"), "📍 Localização");
  assert.equal(previewForKind("coisa_nova"), "[coisa_nova]");
  assert.equal(previewForKind(null), "[mensagem]");
});
