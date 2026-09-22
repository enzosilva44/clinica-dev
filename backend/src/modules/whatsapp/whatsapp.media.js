// Download de mídia recebida pela Cloud API.
//
// A Meta NÃO manda o arquivo no webhook — manda só um id. Para ter a imagem é
// preciso: (1) GET /{mediaId} devolve uma url temporária, (2) baixar essa url
// com o mesmo Bearer token. A url do passo 1 não é pública: sem o header de
// autorização ela responde 401.
//
// ⚠️ Prazo: o id expira em ~14 dias na Meta. Mídia não baixada na hora que o
// webhook chega é perdida — por isso o download acontece no fluxo do webhook e
// o arquivo vai para o S3, que é o nosso guardião de longo prazo.
const META_API_VERSION = "v20.0";

// Teto de segurança. A Meta já limita no envio (imagem 5MB, vídeo/doc 100MB),
// mas o backend não pode confiar num limite que não é ele quem aplica: sem isto
// um arquivo grande viraria um buffer de 100MB na heap da EC2.
const MAX_BYTES = 25 * 1024 * 1024; // 25MB

// Extensão a partir do mime, para o arquivo salvo no S3 não ficar sem sufixo.
// Só os tipos que o WhatsApp realmente entrega; o resto cai no default.
const EXT_BY_MIME = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "video/mp4": ".mp4",
  "video/3gpp": ".3gp",
  "audio/ogg": ".ogg",
  "audio/mpeg": ".mp3",
  "audio/mp4": ".m4a",
  "audio/amr": ".amr",
  "application/pdf": ".pdf",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "text/plain": ".txt",
};

export function extensionForMime(mime) {
  if (!mime) return "";
  // O mime da Meta às vezes vem com parâmetro: "audio/ogg; codecs=opus".
  const base = String(mime).split(";")[0].trim().toLowerCase();
  return EXT_BY_MIME[base] ?? "";
}

// Extrai o nó de mídia da mensagem do webhook, seja qual for o tipo.
// Devolve null quando a mensagem não tem anexo (texto, botão, interactive).
export function extractMediaRef(msg) {
  if (!msg) return null;
  const type = msg.type;
  // sticker é imagem para todos os efeitos práticos de exibição.
  const node = msg.image || msg.document || msg.audio || msg.video || msg.sticker;
  if (!node?.id) return null;

  return {
    mediaId: node.id,
    mimeType: node.mime_type ?? null,
    // Só documento traz nome de arquivo; nos outros a Meta não manda nada.
    filename: node.filename ?? null,
    // caption é a legenda que a pessoa digitou junto com a foto — é texto de
    // verdade e precisa aparecer na conversa, não pode ser descartado.
    caption: node.caption ?? null,
    type: type === "sticker" ? "image" : type,
  };
}

// Busca a URL temporária do arquivo. Passo 1 de 2.
async function fetchMediaUrl(mediaId, accessToken) {
  const res = await fetch(`https://graph.facebook.com/${META_API_VERSION}/${mediaId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Meta respondeu ${res.status} ao resolver a mídia ${mediaId}: ${body.slice(0, 200)}`);
  }
  return res.json(); // { url, mime_type, file_size, id, ... }
}

// Baixa o binário. Passo 2 de 2 — exige o MESMO Bearer token.
async function fetchMediaBinary(url, accessToken) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) {
    throw new Error(`Meta respondeu ${res.status} ao baixar o binário da mídia.`);
  }

  // Corta cedo quando o Content-Length já denuncia arquivo grande demais,
  // para não gastar banda e memória baixando o que será descartado.
  const declared = Number(res.headers.get("content-length") || 0);
  if (declared > MAX_BYTES) {
    throw new Error(`Mídia de ${declared} bytes excede o limite de ${MAX_BYTES}.`);
  }

  const buffer = Buffer.from(await res.arrayBuffer());
  // Revalida no buffer real: Content-Length pode vir ausente ou mentir.
  if (buffer.length > MAX_BYTES) {
    throw new Error(`Mídia de ${buffer.length} bytes excede o limite de ${MAX_BYTES}.`);
  }
  return buffer;
}

// Baixa a mídia e devolve { buffer, mimeType, filename, sizeBytes }.
// Lança em qualquer falha — quem chama decide se isso derruba a mensagem
// (não deve: a mensagem vale mais que o anexo).
export async function downloadWhatsAppMedia(mediaId, config = {}) {
  const accessToken = config.accessToken || process.env.WHATSAPP_ACCESS_TOKEN;
  if (!accessToken) throw new Error("WhatsApp não configurado — falta o Access Token.");

  const meta = await fetchMediaUrl(mediaId, accessToken);
  if (!meta?.url) throw new Error(`Meta não devolveu url para a mídia ${mediaId}.`);

  const buffer = await fetchMediaBinary(meta.url, accessToken);

  return {
    buffer,
    mimeType: meta.mime_type ?? config.mimeType ?? "application/octet-stream",
    filename: config.filename ?? null,
    sizeBytes: buffer.length,
  };
}
