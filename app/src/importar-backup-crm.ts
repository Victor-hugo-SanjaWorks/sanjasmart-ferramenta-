/**
 * Importa o backup "SanjaSmartLocal" (protótipo CRM + Growth Command Center) para o CRM.
 *
 * Sem --gravar só mostra o resumo. Leads já importados são pulados, então rodar de novo
 * não duplica nem sobrescreve o que foi editado no CRM.
 *
 *   node dist/importar-backup-crm.js - [--gravar] [--incluir-arquivados] < backup.json
 */
import { readFileSync } from 'node:fs';
import { inicializarBancoCrm } from './crm-store.js';
import { pool } from './pg-pool.js';
import { CAMPO_PERDIDO, ETAPAS, colunaDaEtapa, garantirFunilComercial } from './crm-funil-comercial.js';

type Lead = {
  id: string;
  name: string;
  value: number;
  stage: number;
  channel?: string;
  product?: string;
  origem?: string;
  action?: string;
  actionDate?: number | null;
  created: number;
  history?: { s: number; at: number }[];
  notes?: { id: string; at: number; text: string }[];
  lost?: boolean;
  lostAt?: number | null;
};
type Backup = { format: string; version: number; target?: number; leads: Lead[]; archived?: Lead[] };

const iso = (ms: number) => new Date(ms).toISOString();
const dia = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

function lerBackup(caminho: string): Backup {
  const b = JSON.parse(readFileSync(caminho === '-' ? 0 : caminho, 'utf8')) as Backup;
  if (b.format !== 'SanjaSmartLocal' || b.version !== 1 || !Array.isArray(b.leads)) {
    throw new Error('Arquivo não é um backup SanjaSmartLocal versão 1.');
  }
  for (const l of [...b.leads, ...(b.archived ?? [])]) {
    if (!l.id || !l.name || !ETAPAS[l.stage] || !Number.isFinite(l.created)) {
      throw new Error(`Lead inválido no backup: ${l.id || l.name || '(sem id)'}`);
    }
  }
  return b;
}

function avisos(leads: Lead[]): string[] {
  const ANO = 365 * 864e5;
  return leads
    .filter((l) => l.actionDate && l.actionDate < l.created - ANO)
    .map((l) => `${l.name}: data da próxima ação suspeita (${dia(l.actionDate!)})`);
}

async function gravar(leads: Lead[], meta: number | undefined): Promise<number> {
  await inicializarBancoCrm();
  const db = await pool.connect();
  let novos = 0;
  try {
    await db.query('BEGIN');
    await garantirFunilComercial(db);

    for (const l of leads) {
      const historico = l.history ?? [];
      const notas = l.notes ?? [];
      const atualizado = Math.max(l.created, ...historico.map((h) => h.at), ...notas.map((n) => n.at));
      const r = await db.query(
        `INSERT INTO crm_contatos (id, coluna_id, nome, origem, valor_oportunidade, automacao_ativa, criado_em, atualizado_em)
         VALUES ($1,$2,$3,$4,$5,FALSE,$6,$7) ON CONFLICT (id) DO NOTHING`,
        [l.id, colunaDaEtapa(l.stage), l.name, l.channel ?? '', String(l.value || 0), iso(l.created), iso(atualizado)],
      );
      if (!r.rowCount) continue;
      novos++;

      const perdidoEm = l.lost ? iso(l.lostAt ?? atualizado) : '';
      for (const [chave, valor] of [['Produto', l.product], ['Cidade', l.origem], [CAMPO_PERDIDO, perdidoEm]]) {
        if (!valor) continue;
        await db.query(`INSERT INTO crm_contato_campos (contato_id, chave, valor) VALUES ($1,$2,$3)`, [l.id, chave, valor]);
      }
      if (l.product) {
        await db.query(`INSERT INTO crm_contato_tags (contato_id, tag) VALUES ($1,$2)`, [l.id, l.product]);
      }
      if (l.action) {
        await db.query(
          `INSERT INTO crm_contato_tarefas (id, contato_id, titulo, vencimento, status) VALUES ($1,$2,$3,$4,'pendente')`,
          [`tar-${l.id}`, l.id, l.action, l.actionDate ? dia(l.actionDate) : ''],
        );
      }
      for (const n of notas) {
        await db.query(
          `INSERT INTO crm_contato_notas (id, contato_id, texto, autor, criado_em) VALUES ($1,$2,$3,'Importado do backup',$4)`,
          [n.id, l.id, n.text, iso(n.at)],
        );
      }
      // Mesmo texto que o Kanban grava ao mover um card, para o histórico ficar uniforme.
      for (const [i, h] of historico.entries()) {
        await db.query(
          `INSERT INTO crm_contato_timeline (id, contato_id, tipo, titulo, detalhe, em)
           VALUES ($1,$2,'kanban','Movido no Kanban',$3,$4)`,
          [`tl-${l.id}-${i}`, l.id, `Para a coluna "${ETAPAS[h.s]}"`, iso(h.at)],
        );
      }
    }

    if (meta && meta > 0) {
      await db.query(
        `INSERT INTO crm_config (chave, valor) VALUES ('dashboard_meta', $1::jsonb) ON CONFLICT (chave) DO NOTHING`,
        [JSON.stringify({ valor: meta })],
      );
    }
    await db.query('COMMIT');
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    db.release();
  }
  return novos;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const caminho = args.find((a) => !a.startsWith('--'));
  if (!caminho) throw new Error('Informe o arquivo do backup (ou - para ler da entrada padrão).');
  const b = lerBackup(caminho);
  const arquivados = args.includes('--incluir-arquivados') ? (b.archived ?? []) : [];
  const leads = [...b.leads, ...arquivados];

  console.log(`Leads: ${leads.length} (arquivados ignorados: ${(b.archived?.length ?? 0) - arquivados.length})`);
  for (const [i, nome] of ETAPAS.entries()) {
    const da = leads.filter((l) => l.stage === i);
    const vgv = da.reduce((n, l) => n + (l.value || 0), 0);
    console.log(`  ${nome.padEnd(18)} ${String(da.length).padStart(3)}  R$ ${vgv.toLocaleString('pt-BR')}`);
  }
  for (const a of avisos(leads)) console.log(`Aviso: ${a}`);

  if (!args.includes('--gravar')) {
    console.log('Nada foi gravado. Repita com --gravar para importar.');
    return;
  }
  const novos = await gravar(leads, b.target);
  console.log(`Importados: ${novos}. Já existiam: ${leads.length - novos}.`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
