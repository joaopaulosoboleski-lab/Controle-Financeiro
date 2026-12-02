import "dotenv/config";
import { createHmac, timingSafeEqual } from "node:crypto";
import express from "express";
import { createClient } from "@supabase/supabase-js";
import { validarLancamento, validarMes, somarTotais, lerRespostaTally } from "./validacao.js";

// AUTENTICAÇÃO (decisão do projeto):
// - POST /lancamentos: SEM token, por enquanto (o token geral está no commit d898e80).
// - GET /transacoes: COM token Bearer (API_TOKEN), porque devolve os dados financeiros da Cláudia.
// - POST /webhooks/tally: COM assinatura do Tally (cabeçalho Tally-Signature, TALLY_SIGNING_SECRET).
// - LOCAL (padrão): ouve só nesta máquina (127.0.0.1 e ::1).
// - PÚBLICO (no Railway, ou HOST=0.0.0.0): ouve na rede. ATENÇÃO: aí qualquer um que tenha a URL
//   grava em nome de qualquer usuário, com a chave que ignora o RLS.

const {
  SUPABASE_URL,
  SUPABASE_KEY,
  API_TOKEN,
  TALLY_SIGNING_SECRET,
  TALLY_CONTA_ID,
  TALLY_CATEGORIA_ID,
  TALLY_CATEGORIA_ENTRADA_ID,
} = process.env;
const PUBLICO =
  process.env.HOST === "0.0.0.0" || Boolean(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT);

// Usuário fixo do GET /transacoes (a Cláudia), até a API ter login.
const USUARIO_TRANSACOES = 1;
// O PostgREST devolve no máximo 1000 linhas por pedido: busca em páginas para não cortar a lista.
const TAMANHO_PAGINA = 1000;

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error("Defina SUPABASE_URL e SUPABASE_KEY (no .env local ou nas Variables do Railway).");
  process.exit(1);
}

// Sem API_TOKEN válido o servidor sobe (o POST continua funcionando), mas o GET /transacoes
// fica fechado: responde 503 em vez de abrir os dados sem proteção.
const tokenEsperado = API_TOKEN && API_TOKEN.length >= 32 ? Buffer.from(API_TOKEN) : null;
if (!tokenEsperado) {
  console.warn("API_TOKEN ausente ou com menos de 32 caracteres: GET /transacoes vai responder 503.");
}

// O formulário do Tally não diz conta nem categoria: vêm destas variáveis e o e-mail decide o
// usuário. TALLY_CATEGORIA_ID é a de SAÍDA; a de ENTRADA é opcional (sem ela, resposta marcada
// "Entrada" dá 422). Sem segredo, conta ou categoria de saída, o webhook fica desligado (503).
const idPositivo = (texto) => (/^\d+$/.test(texto ?? "") && Number(texto) > 0 ? Number(texto) : null);
const tally = {
  segredo: TALLY_SIGNING_SECRET || null,
  conta_id: idPositivo(TALLY_CONTA_ID),
  categoria_id: { saida: idPositivo(TALLY_CATEGORIA_ID), entrada: idPositivo(TALLY_CATEGORIA_ENTRADA_ID) },
};
const tallyConfigurado = Boolean(tally.segredo && tally.conta_id && tally.categoria_id.saida);
if (!tallyConfigurado) {
  console.warn("Falta TALLY_SIGNING_SECRET, TALLY_CONTA_ID ou TALLY_CATEGORIA_ID: POST /webhooks/tally vai responder 503.");
}

// SUPABASE_KEY é a chave service_role (ou secret): o supabase.sql liga RLS sem políticas e
// revoga anon/authenticated, então só ela consegue gravar. Por isso fica só neste servidor.
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// O detalhe do erro do banco ou da rede (coluna, constraint, host) vai só para o log do
// servidor (aparece no painel do Railway). Quem chamou recebe uma mensagem nossa.
const MENSAGEM_ERRO_BANCO = "Não foi possível falar com o banco de dados. Tente de novo em instantes.";
function registrarErroBanco(onde, erro) {
  console.error(`[erro do banco] ${onde}:`, erro?.message ?? erro);
}

// Devolve null se o token confere, ou o motivo da recusa (sem revelar nada do token esperado).
function problemaNoToken(cabecalho) {
  if (!cabecalho) return "Falta o cabeçalho Authorization: Bearer <token>.";
  const partes = cabecalho.trim().split(/\s+/);
  if (partes.length !== 2 || partes[0].toLowerCase() !== "bearer") {
    return "Use o formato Authorization: Bearer <token> (uma vez só a palavra Bearer).";
  }
  const recebido = Buffer.from(partes[1]);
  if (recebido.length !== tokenEsperado.length || !timingSafeEqual(recebido, tokenEsperado)) {
    return "Token inválido.";
  }
  return null;
}

// O Tally assina cada envio: Tally-Signature = base64(HMAC-SHA256(corpo, signing secret)).
// A conta é feita sobre os bytes que chegaram (corpoBruto), não sobre o JSON já interpretado.
function assinaturaTallyConfere(corpoBruto, assinatura) {
  if (!corpoBruto || typeof assinatura !== "string") return false;
  const esperada = createHmac("sha256", tally.segredo).update(corpoBruto).digest();
  const recebida = Buffer.from(assinatura.trim(), "base64");
  return recebida.length === esperada.length && timingSafeEqual(recebida, esperada);
}

function exigirToken(req, res, next) {
  if (!tokenEsperado) return res.status(503).json({ erro: "Leitura desligada: o servidor está sem API_TOKEN." });
  const problema = problemaNoToken(req.get("authorization"));
  if (problema) return res.status(401).json({ erro: problema });
  next();
}

// Mesma regra do conferirDono do app (R8): conta e categoria do usuário, categoria ativa
// e do mesmo tipo do lançamento. Devolve { erro, status } ou null.
async function conferirDono({ usuario_id, conta_id, categoria_id, tipo }) {
  const conta = await supabase
    .from("contas")
    .select("conta_id")
    .eq("conta_id", conta_id)
    .eq("usuario_id", usuario_id)
    .maybeSingle();
  if (conta.error) {
    registrarErroBanco("conferir conta", conta.error);
    return { status: 500, erro: MENSAGEM_ERRO_BANCO };
  }
  if (!conta.data) return { status: 400, erro: "Conta inválida." };

  const categoria = await supabase
    .from("categorias")
    .select("tipo")
    .eq("categoria_id", categoria_id)
    .eq("usuario_id", usuario_id)
    .eq("ativa", true)
    .maybeSingle();
  if (categoria.error) {
    registrarErroBanco("conferir categoria", categoria.error);
    return { status: 500, erro: MENSAGEM_ERRO_BANCO };
  }
  if (!categoria.data) return { status: 400, erro: "Categoria inválida." };
  if (categoria.data.tipo !== tipo) {
    return { status: 400, erro: "A categoria escolhida não é do mesmo tipo (entrada ou saída) do lançamento." };
  }
  return null;
}

// Previstos ficam fora, como em todo total real do app (ver previstos.sql). Mas o banco da API
// pode ainda não ter rodado o previstos.sql: sem a coluna, nenhum lançamento é previsto e o
// filtro sai. Fica guardado para não repetir a tentativa a cada pedido.
const COLUNA_INEXISTENTE = "42703"; // código do Postgres para "column does not exist"
let bancoTemPrevisto = true;

// Lançamentos REALIZADOS do usuário em [de, ate). Lança o erro do banco para a rota tratar.
async function buscarLancamentos(usuario_id, de, ate) {
  try {
    return await buscarPaginas(usuario_id, de, ate);
  } catch (e) {
    if (!bancoTemPrevisto || e?.code !== COLUNA_INEXISTENTE || !String(e.message).includes("previsto")) throw e;
    console.warn("Coluna lancamentos.previsto não existe neste banco (previstos.sql não rodou): lendo sem o filtro.");
    bancoTemPrevisto = false;
    return buscarPaginas(usuario_id, de, ate);
  }
}

async function buscarPaginas(usuario_id, de, ate) {
  const todos = [];
  for (let inicio = 0; ; inicio += TAMANHO_PAGINA) {
    let consulta = supabase
      .from("lancamentos")
      .select("lancamento_id, data_lancamento, tipo, valor, descricao, conta_id, categoria_id")
      .eq("usuario_id", usuario_id);
    if (bancoTemPrevisto) consulta = consulta.eq("previsto", false);
    const { data, error } = await consulta
      .gte("data_lancamento", de)
      .lt("data_lancamento", ate)
      .order("data_lancamento", { ascending: true })
      .order("lancamento_id", { ascending: true })
      .range(inicio, inicio + TAMANHO_PAGINA - 1);
    if (error) throw error;
    todos.push(...data);
    if (data.length < TAMANHO_PAGINA) return todos;
  }
}

const app = express();
app.disable("x-powered-by");

// POST /webhooks/tally: resposta do formulário do Tally vira um lançamento (entrada ou saída).
// Fica ANTES do express.json geral porque tem parser próprio: guarda o corpo bruto para
// conferir a assinatura e aceita até 100kb (o Tally real manda os campos com metadados).
app.post(
  "/webhooks/tally",
  express.json({
    limit: "100kb",
    verify: (req, _res, buf) => {
      req.corpoBruto = buf;
    },
  }),
  async (req, res) => {
    if (!tallyConfigurado) {
      return res.status(503).json({ erro: "Webhook do Tally desligado: falta configuração no servidor." });
    }
    if (!assinaturaTallyConfere(req.corpoBruto, req.get("tally-signature"))) {
      return res.status(401).json({ erro: "Assinatura do Tally ausente ou inválida." });
    }

    const { erro, dados } = lerRespostaTally(req.body);
    if (erro) return res.status(400).json({ erro });

    try {
      // Achar o usuário pelo e-mail não é checagem de duplicado: essa fica só no upsert abaixo.
      const usuario = await supabase.from("usuarios").select("usuario_id").eq("email", dados.email).maybeSingle();
      if (usuario.error) {
        registrarErroBanco("achar usuário do Tally", usuario.error);
        return res.status(500).json({ erro: MENSAGEM_ERRO_BANCO });
      }
      if (!usuario.data) return res.status(422).json({ erro: "Nenhum usuário cadastrado com este e-mail." });
      const { usuario_id } = usuario.data;

      const categoria_id = tally.categoria_id[dados.tipo];
      if (!categoria_id) {
        return res.status(422).json({ erro: "Resposta de Entrada, mas o servidor não tem TALLY_CATEGORIA_ENTRADA_ID." });
      }

      // A conta e a categoria das variáveis precisam ser deste usuário, e a categoria, do tipo marcado.
      const problema = await conferirDono({ usuario_id, conta_id: tally.conta_id, categoria_id, tipo: dados.tipo });
      if (problema?.status === 500) return res.status(500).json({ erro: problema.erro });
      if (problema) {
        return res.status(422).json({ erro: `A conta/categoria do Tally não serve para este usuário: ${problema.erro}` });
      }

      // Idempotência no banco: ON CONFLICT (submissao_tally) DO NOTHING. Dois envios iguais, mesmo
      // ao mesmo tempo, viram um lançamento só; o repetido volta sem linha (data = []).
      const { data, error } = await supabase
        .from("lancamentos")
        .upsert(
          {
            usuario_id,
            conta_id: tally.conta_id,
            categoria_id,
            tipo: dados.tipo,
            valor: dados.valor,
            data_lancamento: dados.data_lancamento,
            descricao: dados.descricao,
            submissao_tally: dados.submissao_tally,
          },
          { onConflict: "submissao_tally", ignoreDuplicates: true },
        )
        .select("lancamento_id");
      if (error) {
        registrarErroBanco("gravar lançamento do Tally", error);
        return res.status(500).json({ erro: MENSAGEM_ERRO_BANCO });
      }
      return res.status(201).json({ duplicado: data.length === 0 });
    } catch (e) {
      registrarErroBanco("webhook do Tally", e);
      return res.status(500).json({ erro: MENSAGEM_ERRO_BANCO });
    }
  },
);

app.use(express.json({ limit: "10kb" }));

// Só diz que o serviço está de pé, sem dado nenhum.
app.get("/health", (req, res) => {
  res.status(200).json({ servico: "caderneta-api", versao: "1.2.0" });
});

app.post("/lancamentos", async (req, res) => {
  const { erro, dados } = validarLancamento(req.body);
  if (erro) return res.status(400).json({ erro });

  try {
    const problema = await conferirDono(dados);
    if (problema) return res.status(problema.status).json({ erro: problema.erro });

    const { data, error } = await supabase
      .from("lancamentos")
      .insert(dados)
      .select("lancamento_id")
      .single();

    if (error) {
      registrarErroBanco("gravar lançamento", error);
      return res.status(500).json({ erro: MENSAGEM_ERRO_BANCO });
    }
    return res.status(201).json({ lancamento_id: data.lancamento_id });
  } catch (e) {
    // Falha de rede/conexão com o Supabase: nunca responde sucesso.
    registrarErroBanco("gravar lançamento", e);
    return res.status(500).json({ erro: MENSAGEM_ERRO_BANCO });
  }
});

// GET /transacoes?mes=AAAA-MM: lançamentos realizados do usuário 1 no mês e totais por tipo.
app.get("/transacoes", exigirToken, async (req, res) => {
  const periodo = validarMes(req.query.mes);
  if (periodo.erro) return res.status(400).json({ erro: periodo.erro });

  try {
    const linhas = await buscarLancamentos(USUARIO_TRANSACOES, periodo.de, periodo.ate);
    const lancamentos = linhas.map((l) => ({ ...l, valor: Number(l.valor) }));
    return res.status(200).json({
      mes: periodo.mes,
      usuario_id: USUARIO_TRANSACOES,
      quantidade: lancamentos.length,
      totais: somarTotais(lancamentos),
      lancamentos,
    });
  } catch (e) {
    registrarErroBanco("listar transações", e);
    return res.status(500).json({ erro: MENSAGEM_ERRO_BANCO });
  }
});

app.use((req, res) => res.status(404).json({ erro: "Rota não encontrada." }));

// JSON malformado ou corpo grande demais chegam aqui pelo express.json().
// O Express só trata como erro o middleware de 4 parâmetros, por isso _next fica.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err, req, res, _next) => {
  const status = err.status ?? err.statusCode ?? 500;
  if (status === 500) console.error("[erro inesperado]", err);
  res.status(status).json({ erro: status === 500 ? "Erro inesperado." : "Corpo JSON inválido." });
});

const PORT = process.env.PORT || 3000;
if (PUBLICO) {
  // O proxy do Railway entra pela rede do contêiner, não pelo 127.0.0.1: precisa ouvir em todas.
  app.listen(PORT, "0.0.0.0", () =>
    console.warn(`API ouvindo na porta ${PORT} (modo PÚBLICO: POST sem token, GET /transacoes com token)`),
  );
} else {
  // Só esta máquina. IPv4 e IPv6 porque, no Windows, "localhost" costuma ir primeiro para ::1.
  app.listen(PORT, "127.0.0.1", () => console.log(`API ouvindo em http://localhost:${PORT} (local)`));
  app.listen(PORT, "::1").on("error", () => {}); // sem IPv6 na máquina: segue só com o IPv4
}
