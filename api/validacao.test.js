import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validarLancamento,
  validarMes,
  somarTotais,
  converterValorBR,
  converterDataBR,
  lerRespostaTally,
} from "./validacao.js";

const corpoTally = {
  data: {
    submissionId: "sub_7f3a9c12",
    fields: { email: "claudia@exemplo.com.br", valor: "1.250,80", data: "05/05/2025", descricao: "mercado do mes" },
  },
};

test("converterValorBR lê o formato brasileiro", () => {
  assert.equal(converterValorBR("1.250,80"), 1250.8);
  assert.equal(converterValorBR("1250,80"), 1250.8);
  assert.equal(converterValorBR("1250,8"), 1250.8);
  assert.equal(converterValorBR("1250"), 1250);
  assert.equal(converterValorBR(" 0,10 "), 0.1);
  assert.equal(converterValorBR("1.234.567,89"), 1234567.89);
  assert.equal(converterValorBR("0,29"), 0.29);
});

test("converterValorBR recusa o que é ambíguo ou de outro formato", () => {
  for (const v of ["", "abc", "1,250.80", "1.25", "12.50", "1.2,00", "1250,801", "-5", "1e3", "R$ 10,00", 1250.8, null]) {
    assert.ok(Number.isNaN(converterValorBR(v)), `devia recusar ${JSON.stringify(v)}`);
  }
});

test("converterDataBR troca DD/MM/AAAA por AAAA-MM-DD e recusa data que não existe", () => {
  assert.equal(converterDataBR("05/05/2025"), "2025-05-05");
  assert.equal(converterDataBR("29/02/2024"), "2024-02-29");
  for (const d of ["31/02/2025", "29/02/2025", "5/5/2025", "2025-05-05", "05-05-2025", "13/13/2025", "", null]) {
    assert.equal(converterDataBR(d), null, `devia recusar ${JSON.stringify(d)}`);
  }
});

test("lerRespostaTally converte o exemplo do enunciado", () => {
  assert.deepEqual(lerRespostaTally(corpoTally), {
    dados: {
      submissao_tally: "sub_7f3a9c12",
      email: "claudia@exemplo.com.br",
      valor: 1250.8,
      data_lancamento: "2025-05-05",
      descricao: "mercado do mes",
    },
  });
});

test("lerRespostaTally aceita fields como lista do Tally real (pelo rótulo)", () => {
  const corpo = {
    data: {
      submissionId: "sub_1",
      fields: [
        { key: "q1", label: "Email", value: "Claudia@Exemplo.com.br" },
        { key: "q2", label: "valor", value: "10,00" },
        { key: "q3", label: "data", value: "01/12/2025" },
      ],
    },
  };
  assert.deepEqual(lerRespostaTally(corpo).dados, {
    submissao_tally: "sub_1",
    email: "claudia@exemplo.com.br",
    valor: 10,
    data_lancamento: "2025-12-01",
    descricao: null,
  });
});

test("lerRespostaTally recusa corpo incompleto ou inválido", () => {
  const campos = corpoTally.data.fields;
  const com = (fields, extra = {}) => ({ data: { submissionId: "sub_1", fields, ...extra } });
  const casos = [
    null,
    {},
    { data: "x" },
    com(campos, { submissionId: "" }),
    com(campos, { submissionId: "a b" }),
    com(campos, { submissionId: 123 }),
    { data: { submissionId: "sub_1" } },
    com({ ...campos, email: "sem-arroba" }),
    com({ ...campos, valor: "0,00" }),
    com({ ...campos, valor: "1,250.80" }),
    com({ ...campos, valor: "100.000.000,00" }),
    com({ ...campos, data: "31/02/2025" }),
    com({ ...campos, descricao: 5 }),
  ];
  for (const corpo of casos) {
    assert.ok(lerRespostaTally(corpo).erro, `devia recusar ${JSON.stringify(corpo)}`);
  }
});

const exemplo = {
  usuario_id: 1,
  conta_id: 1,
  categoria_id: 1,
  tipo: "saida",
  valor: 1250.8,
  data_lancamento: "2025-05-05",
  descricao: "mercado do mes",
};

test("aceita o exemplo do enunciado", () => {
  assert.deepEqual(validarLancamento(exemplo), { dados: exemplo });
});

test("descrição vazia vira null e é aparada", () => {
  assert.equal(validarLancamento({ ...exemplo, descricao: "   " }).dados.descricao, null);
  assert.equal(validarLancamento({ ...exemplo, descricao: undefined }).dados.descricao, null);
  assert.equal(validarLancamento({ ...exemplo, descricao: " a " }).dados.descricao, "a");
});

test("rejeita campos inválidos", () => {
  const casos = [
    null,
    [],
    { ...exemplo, usuario_id: "1" },
    { ...exemplo, conta_id: 0 },
    { ...exemplo, categoria_id: 1.5 },
    { ...exemplo, tipo: "Saida" },
    { ...exemplo, valor: 0 },
    { ...exemplo, valor: -10 },
    { ...exemplo, valor: "abc" },
    { ...exemplo, valor: "" },
    { ...exemplo, valor: "1.250,80" },
    { ...exemplo, valor: "1e3" },
    { ...exemplo, valor: "0x10" },
    { ...exemplo, valor: "-5" },
    { ...exemplo, valor: "0.00" },
    { ...exemplo, valor: "10.123" },
    { ...exemplo, valor: true },
    { ...exemplo, valor: [5] },
    { ...exemplo, valor: null },
    { ...exemplo, valor: 10.123 },
    { ...exemplo, valor: 100000000 },
    { ...exemplo, data_lancamento: "2025-02-30" },
    { ...exemplo, data_lancamento: "05/05/2025" },
    { ...exemplo, descricao: 123 },
  ];
  for (const corpo of casos) {
    assert.ok(validarLancamento(corpo).erro, `deveria rejeitar ${JSON.stringify(corpo)}`);
  }
});

test("aceita valor como texto com ponto decimal e devolve número", () => {
  assert.equal(validarLancamento({ ...exemplo, valor: "325.00" }).dados.valor, 325);
  assert.equal(validarLancamento({ ...exemplo, valor: " 1250.80 " }).dados.valor, 1250.8);
  assert.equal(validarLancamento({ ...exemplo, valor: "89" }).dados.valor, 89);
});

test("aceita valores com duas casas sem erro de ponto flutuante", () => {
  assert.equal(validarLancamento({ ...exemplo, valor: 0.1 + 0.2 }).dados.valor, 0.3);
  assert.equal(validarLancamento({ ...exemplo, valor: 99999999.99 }).dados.valor, 99999999.99);
});

test("validarMes aceita AAAA-MM e monta o período [dia 1, dia 1 do mês seguinte)", () => {
  assert.deepEqual(validarMes("2025-05"), { mes: "2025-05", de: "2025-05-01", ate: "2025-06-01" });
  assert.deepEqual(validarMes("2025-02"), { mes: "2025-02", de: "2025-02-01", ate: "2025-03-01" });
  assert.deepEqual(validarMes("2025-12"), { mes: "2025-12", de: "2025-12-01", ate: "2026-01-01" });
});

test("validarMes recusa o que não é AAAA-MM", () => {
  const casos = [
    undefined,
    "",
    "2025-13",
    "2025-00",
    "2025-5",
    "25-05",
    "2025-05-01",
    "2025/05",
    " 2025-05",
    "0000-05",
    ["2025-05", "2025-06"],
    { mes: "2025-05" },
  ];
  for (const mes of casos) {
    assert.ok(validarMes(mes).erro, `devia recusar ${JSON.stringify(mes)}`);
  }
});

test("somarTotais soma em centavos e devolve zeros para mês vazio", () => {
  assert.deepEqual(somarTotais([]), { entrada: 0, saida: 0, saldo: 0 });
  const lancamentos = [
    { tipo: "saida", valor: 0.1 },
    { tipo: "saida", valor: "0.20" },
    { tipo: "entrada", valor: 1250.8 },
  ];
  assert.deepEqual(somarTotais(lancamentos), { entrada: 1250.8, saida: 0.3, saldo: 1250.5 });
});
