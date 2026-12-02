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

// ---------- Webhook do Tally ----------

// "1.250,80" -> 1250.8. Formato brasileiro: ponto só como milhar (grupos de 3) e vírgula
// decimal com 1 ou 2 casas. Aceita também sem milhar ("1250,80") e inteiro ("1250").
// Recusa o que é ambíguo ou de outro formato: "1,250.80", "1.25", "12.50", "1.2,00", "-5".
// Devolve NaN quando não reconhece.
export function converterValorBR(texto) {
  if (typeof texto !== "string") return NaN;
  const t = texto.trim();
  if (!/^(\d{1,3}(\.\d{3})+|\d+)(,\d{1,2})?$/.test(t)) return NaN;
  const [inteiro, decimal = ""] = t.replace(/\./g, "").split(",");
  // Em centavos inteiros: evita 1250.8 * 100 = 125079.99999999999.
  return (Number(inteiro) * 100 + Number(decimal.padEnd(2, "0"))) / 100;
}

// "05/05/2025" -> "2025-05-05". Devolve null para formato errado ou data que não existe (31/02).
export function converterDataBR(texto) {
  if (typeof texto !== "string") return null;
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(texto.trim());
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  return dataValida(iso) ? iso : null;
}

// Rótulo da pergunta -> chave comparável: sem acento, minúsculo e só letras/dígitos.
// "e-mail" -> "email", "Descrição" -> "descricao", "Tipo de Lançamento" -> "tipodelancamento".
export function normalizarRotulo(texto) {
  return String(texto ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

// Que pergunta do formulário alimenta cada campo do lançamento (pelo rótulo normalizado).
// Se o rótulo mudar no Tally, e-mail e data ainda são achados pelo tipo da pergunta.
const CAMPO_POR_ROTULO = {
  email: "email",
  tipo: "tipo",
  tipodelancamento: "tipo",
  valor: "valor",
  data: "data",
  datadolancamento: "data",
  descricao: "descricao",
};
const CAMPO_POR_TIPO_DE_PERGUNTA = { INPUT_EMAIL: "email", INPUT_DATE: "data" };

// O Tally real manda "fields" como lista [{ label, type, value, options? }]; o formato combinado
// no começo era um objeto { email, valor, data, descricao }. Aceita os dois.
function lerCampos(fields) {
  if (fields && typeof fields === "object" && !Array.isArray(fields)) return fields;
  if (!Array.isArray(fields)) return null;

  const campos = {};
  for (const f of fields) {
    if (!f || typeof f !== "object") continue;
    const campo = CAMPO_POR_ROTULO[normalizarRotulo(f.label)] ?? CAMPO_POR_TIPO_DE_PERGUNTA[f.type];
    if (!campo || campo in campos) continue; // a primeira pergunta que casar vale
    let valor = f.value;
    // Dropdown/múltipla escolha: value é a lista de ids das opções; troca pelo texto da opção.
    if (Array.isArray(valor) && Array.isArray(f.options)) {
      const textos = valor.map((id) => f.options.find((o) => o && o.id === id)?.text).filter(Boolean);
      valor = textos.length === 1 ? textos[0] : textos; // mais de uma opção fica lista e é recusada
    }
    campos[campo] = valor;
  }
  return campos;
}

// Valor do Tally: número (pergunta do tipo número, ex.: 300 ou 10.5) ou texto brasileiro ("1.250,80").
export function lerValorTally(valor) {
  if (typeof valor === "number") return Number.isFinite(valor) && duasCasas(valor) ? valor : NaN;
  return converterValorBR(valor);
}

// Dia do envio no fuso do Brasil. createdAt vem em UTC: "2026-12-02T00:55:25Z" é 01/12 às 21:55
// em Brasília, e o lançamento é do dia 01.
export function dataDoEnvio(criadoEm) {
  const d = typeof criadoEm === "string" ? new Date(criadoEm) : null;
  if (!d || Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

// Data do lançamento: pergunta "data" em DD/MM/AAAA (texto) ou AAAA-MM-DD (pergunta de data do
// Tally). Sem a pergunta (ou sem resposta), vale o dia do envio.
function lerDataTally(valor, criadoEm) {
  if (valor == null || valor === "") return dataDoEnvio(criadoEm);
  if (typeof valor !== "string") return null;
  if (dataValida(valor.trim())) return valor.trim();
  return converterDataBR(valor);
}

// "Saída"/"saida"/"SAÍDA" -> "saida". Sem a pergunta, é saída (o combinado no começo).
function lerTipoTally(valor) {
  if (valor == null || valor === "") return "saida";
  const t = typeof valor === "string" ? normalizarRotulo(valor) : "";
  return t === "entrada" || t === "saida" ? t : null;
}

// Corpo do webhook -> { erro } ou
// { dados: { submissao_tally, email, tipo, valor, data_lancamento, descricao } }.
export function lerRespostaTally(corpo) {
  const data = corpo && typeof corpo === "object" ? corpo.data : null;
  if (!data || typeof data !== "object") return { erro: "Corpo sem o objeto data." };

  const { submissionId } = data;
  if (typeof submissionId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(submissionId)) {
    return { erro: "submissionId ausente ou inválido." };
  }

  const campos = lerCampos(data.fields);
  if (!campos) return { erro: "Corpo sem data.fields." };

  const email = typeof campos.email === "string" ? campos.email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { erro: "email inválido." };

  const tipo = lerTipoTally(campos.tipo);
  if (!tipo) return { erro: "Tipo de Lançamento deve ser Entrada ou Saída." };

  const valor = lerValorTally(campos.valor);
  if (!Number.isFinite(valor) || valor <= 0) {
    return { erro: "valor deve ser um número maior que zero, com até duas casas (ex.: 300, 10.5 ou 1.250,80)." };
  }
  if (valor > VALOR_MAXIMO) return { erro: "valor acima do máximo permitido." };

  const data_lancamento = lerDataTally(campos.data, data.createdAt);
  if (!data_lancamento) return { erro: "data deve ser uma data DD/MM/AAAA válida." };

  const { descricao } = campos;
  if (descricao != null && typeof descricao !== "string") return { erro: "descricao deve ser texto." };
  const texto = typeof descricao === "string" ? descricao.trim() : "";

  return {
    dados: {
      submissao_tally: submissionId,
      email,
      tipo,
      valor,
      data_lancamento,
      descricao: texto === "" ? null : texto,
    },
  };
}
