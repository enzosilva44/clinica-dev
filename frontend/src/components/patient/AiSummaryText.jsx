// O resumo vem da IA como texto puro, mas modelos teimam em devolver markdown
// (## títulos, **negrito**, listas). Resumos gerados antes do ajuste do prompt
// já estão gravados assim no banco — por isso a limpeza acontece aqui, na
// exibição, e não só na geração.
function limpar(texto) {
  return (
    texto
      .replace(/```[a-z]*\n?/gi, "")
      // Os resumos antigos vêm numa linha só, com as seções coladas no meio do
      // texto ("...08/07/2026. **Padrão de resposta:** Paciente..."). Quebra
      // ANTES de tirar o negrito — depois não sobra como separar as seções.
      .replace(/\s*\*\*([^*\n]{3,40}:)\*\*\s*/g, "\n\n$1 ")
      // Título de abertura ("# RESUMO CLÍNICO — ENZO") não agrega: o nome do
      // paciente já está no topo da tela.
      .replace(/^\s*#{1,6}\s*RESUMO CL[ÍI]NICO\b[^\n]*/i, "")
      .replace(/^\s*#{1,6}\s*/gm, "")
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/(?<!\*)\*(?!\s)(.+?)(?<!\s)\*(?!\*)/g, "$1")
      .replace(/^\s*[-*•]\s+/gm, "")
      .trim()
  );
}

// "**Procedimentos realizados:** Toxina..." vira um rótulo em negrito seguido
// do texto, em vez de asteriscos soltos no meio do parágrafo.
function Paragrafo({ texto, className, labelClassName }) {
  const rotulo = texto.match(/^([^:\n]{3,40}):\s+(.+)$/s);
  if (rotulo) {
    return (
      <p className={className}>
        <span className={labelClassName}>{rotulo[1]}:</span> {rotulo[2]}
      </p>
    );
  }
  return <p className={className}>{texto}</p>;
}

export default function AiSummaryText({
  children,
  className = "text-sm text-white/75 leading-relaxed",
  labelClassName = "font-semibold text-white/90",
}) {
  if (!children) return null;

  const limpo = limpar(children);

  // Cada quebra de linha vira um parágrafo: no texto em prosa os parágrafos já
  // vêm separados por linha em branco, e assim itens de lista não se fundem
  // num bloco só quando a IA devolve tópicos em linhas simples.
  const blocos = limpo
    .split(/\n+/)
    .map((b) => b.trim())
    .filter(Boolean);

  return (
    <div className="space-y-2">
      {blocos.map((bloco, i) => (
        <Paragrafo
          key={i}
          texto={bloco}
          className={className}
          labelClassName={labelClassName}
        />
      ))}
    </div>
  );
}
