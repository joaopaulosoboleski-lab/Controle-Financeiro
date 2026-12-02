-- Webhook do Tally (POST /webhooks/tally da API em api/). Idempotente: pode rodar mais de uma vez.
-- Rode no SQL Editor do Supabase que a API usa (o SUPABASE_URL de api/.env).

-- 1) Pré-requisito que o banco da API não tem: ele foi criado com um schema.sql antigo, sem
--    categorias.ativa. Sem esta coluna o conferirDono da API falha e tanto o POST /lancamentos
--    quanto o webhook respondem 500. As categorias que já existem ficam ativas.
ALTER TABLE categorias ADD COLUMN IF NOT EXISTS ativa BOOLEAN NOT NULL DEFAULT TRUE;

-- 2) De qual resposta do Tally o lançamento veio. NULL = não veio do Tally.
ALTER TABLE lancamentos ADD COLUMN IF NOT EXISTS submissao_tally TEXT;

-- 3) O mesmo submissionId nunca vira dois lançamentos. O índice NÃO pode ser parcial
--    (sem WHERE): o upsert da API usa ON CONFLICT (submissao_tally), e o Postgres só aceita
--    isso com um índice único na coluna inteira. Vários NULL convivem (NULL não repete NULL).
CREATE UNIQUE INDEX IF NOT EXISTS uq_lancamentos_submissao_tally ON lancamentos (submissao_tally);
