/**
 * Funil comercial da aba Pipeline: separado do funil principal para os contatos que
 * chegam pelo WhatsApp não se misturarem com as oportunidades.
 */
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { pool } from './pg-pool.js';
import { invalidateBoardCache } from './crm-board-http.js';

export const FUNIL_ID = 'pipe-sanja';
export const ETAPAS = ['Qualificados', 'Proj. Ilustrativo', 'Proposta', 'Negociação', 'Fechamento', 'Contrato', 'Standby'];
const CORES = ['#10205F', '#1634B8', '#145CFF', '#4C8DFF', '#A9C6FF', '#10B981', '#D93A3A'];
export const colunaDaEtapa = (etapa: number) => `col-sanja-${etapa}`;
/** Campos personalizados que tiram o lead do quadro sem apagar nada. */
export const CAMPO_PERDIDO = 'Perdido em';
export const CAMPO_ARQUIVADO = 'Arquivado em';
/** Telefone do cliente, guardado como campo do lead (sem a trava de telefone único do CRM do WhatsApp). */
export const CAMPO_TELEFONE = 'Telefone';

export async function garantirFunilComercial(db: Pick<PoolClient, 'query'> = pool): Promise<void> {
  await db.query(
    `INSERT INTO crm_pipelines (id, nome, principal, ordem)
     SELECT $1, 'Comercial Sanja Smart', FALSE, COALESCE(MAX(ordem), -1) + 1 FROM crm_pipelines
     ON CONFLICT (id) DO NOTHING`,
    [FUNIL_ID],
  );
  for (const [i, titulo] of ETAPAS.entries()) {
    await db.query(
      `INSERT INTO crm_colunas (id, titulo, cor, ordem, pipeline_id) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (id) DO NOTHING`,
      [colunaDaEtapa(i), titulo, CORES[i], i, FUNIL_ID],
    );
  }
}

export interface DadosLead {
  name: string;
  value: number;
  stage: number;
  channel: string;
  product: string;
  action: string;
  actionDate: string;
  origem: string;
  telefone: string;
}

export class LeadInvalido extends Error {}

export function validarLead(corpo: unknown): DadosLead {
  const c = (corpo ?? {}) as Record<string, unknown>;
  const texto = (v: unknown, max = 200) => String(v ?? '').trim().slice(0, max);
  const dados: DadosLead = {
    name: texto(c.name),
    value: Number(c.value),
    stage: Number(c.stage),
    channel: texto(c.channel),
    product: texto(c.product),
    action: texto(c.action, 500),
    actionDate: texto(c.actionDate, 10),
    origem: texto(c.origem),
    telefone: texto(c.telefone, 30),
  };
  if (!dados.name) throw new LeadInvalido('Informe o nome do lead.');
  if (!Number.isFinite(dados.value) || dados.value <= 0) throw new LeadInvalido('Informe um VGV maior que zero.');
  validarEtapa(dados.stage);
  const digitos = dados.telefone.replace(/\D/g, '');
  if (dados.telefone && (digitos.length < 8 || digitos.length > 15)) throw new LeadInvalido('Telefone inválido. Informe o DDD e o número.');
  if (dados.actionDate && !/^\d{4}-\d{2}-\d{2}$/.test(dados.actionDate)) throw new LeadInvalido('Data inválida.');
  return dados;
}

export function validarEtapa(etapa: number): void {
  if (!Number.isInteger(etapa) || etapa < 0 || etapa >= ETAPAS.length) throw new LeadInvalido('Etapa inválida.');
}

async function transacao<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const r = await fn(db);
    await db.query('COMMIT');
    invalidateBoardCache();
    return r;
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    db.release();
  }
}

/** Trava o lead e garante que ele é do funil comercial: estas rotas não mexem nos outros contatos. */
async function travarLead(db: PoolClient, id: string): Promise<{ coluna_id: string }> {
  const { rows } = await db.query<{ coluna_id: string }>(
    `SELECT c.coluna_id FROM crm_contatos c JOIN crm_colunas col ON col.id = c.coluna_id
      WHERE c.id = $1 AND col.pipeline_id = $2 FOR UPDATE OF c`,
    [id, FUNIL_ID],
  );
  if (!rows[0]) throw new LeadInvalido('Lead não encontrado.');
  return rows[0];
}

async function registrarEtapa(db: PoolClient, id: string, etapa: number, em: string): Promise<void> {
  const { rows } = await db.query<{ titulo: string }>(`SELECT titulo FROM crm_colunas WHERE id = $1`, [colunaDaEtapa(etapa)]);
  await db.query(
    `INSERT INTO crm_contato_timeline (id, contato_id, tipo, titulo, detalhe, em)
     VALUES ($1,$2,'kanban','Movido no Kanban',$3,$4)`,
    [`tl-${randomUUID()}`, id, `Para a coluna "${rows[0]?.titulo ?? ETAPAS[etapa]}"`, em],
  );
}

async function definirCampo(db: PoolClient, id: string, chave: string, valor: string): Promise<void> {
  await db.query(`DELETE FROM crm_contato_campos WHERE contato_id = $1 AND chave = $2`, [id, chave]);
  if (valor) await db.query(`INSERT INTO crm_contato_campos (contato_id, chave, valor) VALUES ($1,$2,$3)`, [id, chave, valor]);
}

async function gravarDados(db: PoolClient, id: string, d: DadosLead): Promise<void> {
  await db.query(
    `UPDATE crm_contatos SET nome = $2, valor_oportunidade = $3, origem = $4, atualizado_em = NOW() WHERE id = $1`,
    [id, d.name, String(d.value), d.channel],
  );
  await definirCampo(db, id, 'Produto', d.product);
  await definirCampo(db, id, 'Cidade', d.origem);
  await definirCampo(db, id, CAMPO_TELEFONE, d.telefone);
  await db.query(`DELETE FROM crm_contato_tarefas WHERE contato_id = $1 AND status != 'concluida'`, [id]);
  if (d.action) {
    await db.query(
      `INSERT INTO crm_contato_tarefas (id, contato_id, titulo, vencimento, status) VALUES ($1,$2,$3,$4,'pendente')`,
      [`tar-${randomUUID()}`, id, d.action, d.actionDate],
    );
  }
}

async function mudarEtapa(db: PoolClient, id: string, etapa: number): Promise<void> {
  const atual = await travarLead(db, id);
  if (atual.coluna_id === colunaDaEtapa(etapa)) return;
  await db.query(`UPDATE crm_contatos SET coluna_id = $2, atualizado_em = NOW() WHERE id = $1`, [id, colunaDaEtapa(etapa)]);
  await registrarEtapa(db, id, etapa, new Date().toISOString());
}

export async function criarLead(d: DadosLead): Promise<string> {
  await garantirFunilComercial();
  return transacao(async (db) => {
    const id = `lead-${randomUUID()}`;
    const agora = new Date().toISOString();
    await db.query(
      `INSERT INTO crm_contatos (id, coluna_id, nome, automacao_ativa, criado_em, atualizado_em)
       VALUES ($1,$2,$3,FALSE,$4,$4)`,
      [id, colunaDaEtapa(d.stage), d.name, agora],
    );
    await gravarDados(db, id, d);
    await registrarEtapa(db, id, d.stage, agora);
    return id;
  });
}

export const atualizarLead = (id: string, d: DadosLead) =>
  transacao(async (db) => {
    await mudarEtapa(db, id, d.stage);
    await travarLead(db, id);
    await gravarDados(db, id, d);
  });

export const moverLead = (id: string, etapa: number) => transacao((db) => mudarEtapa(db, id, etapa));

export const anotarLead = (id: string, texto: string, autor: string) =>
  transacao(async (db) => {
    const nota = texto.trim().slice(0, 5000);
    if (!nota) throw new LeadInvalido('Escreva a nota antes de registrar.');
    await travarLead(db, id);
    await db.query(`INSERT INTO crm_contato_notas (id, contato_id, texto, autor) VALUES ($1,$2,$3,$4)`, [
      `nota-${randomUUID()}`, id, nota, autor,
    ]);
    await db.query(`UPDATE crm_contatos SET atualizado_em = NOW() WHERE id = $1`, [id]);
  });

/** Marca ou desfaz "perdido"/"arquivado". */
export const sinalizarLead = (id: string, campo: string, ligado: boolean) =>
  transacao(async (db) => {
    await travarLead(db, id);
    await definirCampo(db, id, campo, ligado ? new Date().toISOString() : '');
  });
