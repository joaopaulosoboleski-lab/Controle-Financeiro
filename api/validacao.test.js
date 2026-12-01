import { test } from "node:test";
import assert from "node:assert/strict";
import { validarLancamento, validarMes, somarTotais } from "./validacao.js";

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
