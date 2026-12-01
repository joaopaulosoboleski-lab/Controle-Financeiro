// Validação pura do corpo de POST /lancamentos (sem banco), para poder ser testada.
// Segue as regras de schema.sql: valor NUMERIC(10,2) positivo, tipo entrada/saida, data real.

const VALOR_MAXIMO = 99999999.99; // NUMERIC(10,2)

function idValido(v) {
  return Number.isInteger(v) && v > 0;
}

function dataValida(texto) {
  if (typeof texto !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(texto)) return false;
  const [ano, mes, dia] = texto.split("-").map(Number);
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  // Rejeita datas que o Date "conserta", como 2025-02-30.
  return d.getUTCFullYear() === ano && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia;
}

function duasCasas(v) {
  return Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;
}

// Número (325.5) ou texto com ponto decimal ("325.00"). Recusa o resto, inclusive o formato
// brasileiro "1.250,80" (ali o ponto é milhar: ambíguo) e o que o Number() aceitaria
// sem querer, como "1e3", "0x10", "" ou true.
function lerValor(valor) {
  if (typeof valor === "number") return valor;
  if (typeof valor === "string" && /^\d+(\.\d+)?$/.test(valor.trim())) return Number(valor);
  return NaN;
}

// Devolve { erro } com a primeira mensagem de erro, ou { dados } pronto para o insert.
export function validarLancamento(corpo) {
  if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) {
    return { erro: "Envie um objeto JSON." };
  }
  const { usuario_id, conta_id, categoria_id, tipo, data_lancamento, descricao } = corpo;
  const valor = lerValor(corpo.valor);

  if (!idValido(usuario_id)) return { erro: "usuario_id inválido." };
  if (!idValido(conta_id)) return { erro: "conta_id inválido." };
  if (!idValido(categoria_id)) return { erro: "categoria_id inválido." };
  if (tipo !== "entrada" && tipo !== "saida") return { erro: "tipo deve ser 'entrada' ou 'saida'." };
  if (!Number.isFinite(valor) || valor <= 0) {
    return { erro: "valor deve ser um número maior que zero (ex.: 325.00 ou \"325.00\")." };
  }
  if (valor > VALOR_MAXIMO) return { erro: "valor acima do máximo permitido." };
  if (!duasCasas(valor)) return { erro: "valor aceita no máximo duas casas decimais." };
  if (!dataValida(data_lancamento)) return { erro: "data_lancamento deve ser uma data AAAA-MM-DD válida." };
  if (descricao != null && typeof descricao !== "string") return { erro: "descricao deve ser texto." };

  const texto = typeof descricao === "string" ? descricao.trim() : "";
  return {
    dados: {
      usuario_id,
      conta_id,
      categoria_id,
      tipo,
      valor: Math.round(valor * 100) / 100,
      data_lancamento,
      descricao: texto === "" ? null : texto,
    },
  };
}

// ?mes=AAAA-MM de GET /transacoes. Devolve { erro } ou { mes, de, ate }, com o período
// meio-aberto [de, ate): "ate" é o dia 1 do mês seguinte, então fevereiro, meses de 30 dias
// e dezembro (vira janeiro do ano seguinte) saem certos sem calcular o último dia.
// Tudo em texto AAAA-MM-DD, sem Date local, para não depender do fuso do servidor.
export function validarMes(mes) {
  // ?mes=a&mes=b chega como array no Express: não é texto, é erro.
  if (typeof mes !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) {
    return { erro: "mes deve estar no formato AAAA-MM (ex.: 2025-05)." };
  }
  const [ano, m] = mes.split("-").map(Number);
  if (ano < 1900) return { erro: "mes deve estar no formato AAAA-MM (ex.: 2025-05)." };
  const proxAno = m === 12 ? ano + 1 : ano;
  const proxMes = m === 12 ? 1 : m + 1;
  return {
    mes,
    de: `${mes}-01`,
    ate: `${String(proxAno).padStart(4, "0")}-${String(proxMes).padStart(2, "0")}-01`,
  };
}

// Totais por tipo somados em centavos inteiros (0.1 + 0.2 em float daria 0.30000000000000004).
// Mês sem lançamentos devolve zeros, nunca chave faltando.
export function somarTotais(lancamentos) {
  const centavos = { entrada: 0, saida: 0 };
  for (const l of lancamentos) {
    if (l.tipo in centavos) centavos[l.tipo] += Math.round(Number(l.valor) * 100);
  }
  return {
    entrada: centavos.entrada / 100,
    saida: centavos.saida / 100,
    saldo: (centavos.entrada - centavos.saida) / 100,
  };
}
