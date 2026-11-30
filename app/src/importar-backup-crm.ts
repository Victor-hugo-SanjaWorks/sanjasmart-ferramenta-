/**
 * Importa o backup "SanjaSmartLocal" (protótipo CRM + Growth Command Center) para o CRM.
 *
 * Os leads entram no funil principal. Sem --gravar só mostra o que seria feito.
 * Quem já existe (mesmo nome) é completado, sem sobrescrever o que está preenchido nem
 * mudar de etapa. Nome apenas parecido trava a gravação até alguém decidir:
 *   --juntar=<idDoBackup>:<idDoContato>   é a mesma pessoa
 *   --novo=<idDoBackup>                   é outra pessoa
 *
 *   node dist/importar-backup-crm.js - [--gravar] [--incluir-arquivados] < backup.json
 */
import { readFileSync } from 'node:fs';
import type { PoolClient } from 'pg';
import { obterPipelinePrincipal } from './crm-pipelines.js';
import { inicializarBancoCrm } from './crm-store.js';
import { pool } from './pg-pool.js';

const ETAPAS = ['Qualificados', 'Proj. Ilustrativo', 'Proposta', 'Negociação', 'Fechamento', 'Contrato', 'Standby'];
const CORES = ['#10205F', '#1634B8', '#145CFF', '#4C8DFF', '#A9C6FF', '#10B981', '#D93A3A'];
const STANDBY = ETAPAS.length - 1;
/** Campo personalizado que liga o contato ao lead do backup (evita importar duas vezes). */
const MARCA = 'ID no backup';
/** Palavras que não identificam ninguém na hora de comparar nomes. */
const GENERICAS = new Set(['construvale', 'area', 'indicacao', 'impacto', 'prefeitura', 'consorcios', 'seguros', 'fazenda', 'cara']);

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

type Contato = { id: string; nome: string; etapa: string; marca: string | null };
type Plano = {
  juntar: { lead: Lead; contato: Contato }[];
  criar: Lead[];
  duvidas: { lead: Lead; candidatos: Contato[] }[];
  feitos: Lead[];
};

const normalizar = (s: string) =>
  s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const palavras = (s: string) => normalizar(s).split(' ').filter((p) => p.length >= 4 && !GENERICAS.has(p));
const chaveEtapa = (s: string) => normalizar(s).replace(/^proj /, 'projeto ');

function planejar(leads: Lead[], contatos: Contato[], args: string[]): Plano {
  const opcao = (nome: string) => args.filter((a) => a.startsWith(`--${nome}=`)).map((a) => a.slice(nome.length + 3));
  const escolhas = new Map(opcao('juntar').map((v) => v.split(':') as [string, string]));
  const novos = new Set(opcao('novo'));
  for (const [leadId, contatoId] of escolhas) {
    if (!leads.some((l) => l.id === leadId) || !contatos.some((c) => c.id === contatoId)) {
      throw new Error(`--juntar=${leadId}:${contatoId} não corresponde a um lead e um contato.`);
    }
  }

  const plano: Plano = { juntar: [], criar: [], duvidas: [], feitos: [] };
  const usados = new Set(escolhas.values());
  const pendentes: Lead[] = [];
  for (const lead of leads) {
    if (contatos.some((c) => c.id === lead.id || c.marca === lead.id)) {
      plano.feitos.push(lead);
      continue;
    }
    const escolhido = contatos.find((c) => c.id === escolhas.get(lead.id));
    if (escolhido) plano.juntar.push({ lead, contato: escolhido });
    else if (novos.has(lead.id)) plano.criar.push(lead);
    else pendentes.push(lead);
  }

  const livres = () => contatos.filter((c) => !usados.has(c.id) && !c.marca);
  const semIgual: Lead[] = [];
  for (const lead of pendentes) {
    const iguais = livres().filter((c) => normalizar(c.nome) === normalizar(lead.name));
    const repetidoNoBackup = pendentes.filter((l) => normalizar(l.name) === normalizar(lead.name)).length > 1;
    if (iguais.length === 1 && !repetidoNoBackup) {
      usados.add(iguais[0].id);
      plano.juntar.push({ lead, contato: iguais[0] });
    } else semIgual.push(lead);
  }
  for (const lead of semIgual) {
    const alvo = new Set(palavras(lead.name));
    const candidatos = livres().filter(
      (c) => normalizar(c.nome) === normalizar(lead.name) || palavras(c.nome).some((p) => alvo.has(p)),
    );
    if (candidatos.length) plano.duvidas.push({ lead, candidatos });
    else plano.criar.push(lead);
  }
  return plano;
}

function mostrar(plano: Plano, colunas: Map<number, string>): void {
  console.log(`\nJá importados: ${plano.feitos.length}`);
  console.log(`Completar contato existente: ${plano.juntar.length}`);
  for (const { lead, contato } of plano.juntar) {
    const etapa = chaveEtapa(ETAPAS[lead.stage]) === chaveEtapa(contato.etapa) ? '' : `  [CRM: ${contato.etapa} | backup: ${ETAPAS[lead.stage]}]`;
    console.log(`  ${lead.name} -> ${contato.nome}${etapa}`);
  }
  console.log(`Criar: ${plano.criar.length}`);
  for (const l of plano.criar) console.log(`  ${l.name} (${colunas.get(l.stage) ?? `${ETAPAS[l.stage]}, coluna nova`})`);
  console.log(`Precisam de decisão: ${plano.duvidas.length}`);
  for (const { lead, candidatos } of plano.duvidas) {
    console.log(`  ${lead.name}`);
    for (const c of candidatos) console.log(`      mesma pessoa que "${c.nome}" (${c.etapa})?  --juntar=${lead.id}:${c.id}`);
    console.log(`      outra pessoa:  --novo=${lead.id}`);
  }
}

/** Colunas do funil principal que correspondem às etapas do backup. */
async function lerFunil(db: PoolClient) {
  const pipeline = await obterPipelinePrincipal(pool);
  if (!pipeline) throw new Error('O CRM não tem funil principal.');
  const { rows } = await db.query<{ id: string; titulo: string; ordem: number }>(
    `SELECT id, titulo, ordem FROM crm_colunas WHERE pipeline_id = $1 ORDER BY ordem`,
    [pipeline.id],
  );
  const porEtapa = new Map<number, { id: string; titulo: string }>();
  for (const [i, nome] of ETAPAS.entries()) {
    const coluna = rows.find((c) => chaveEtapa(c.titulo) === chaveEtapa(nome));
    if (coluna) porEtapa.set(i, coluna);
  }
  const { rows: contatos } = await db.query<Contato>(
    `SELECT c.id, c.nome, col.titulo AS etapa, m.valor AS marca
       FROM crm_contatos c
       JOIN crm_colunas col ON col.id = c.coluna_id
       LEFT JOIN crm_contato_campos m ON m.contato_id = c.id AND m.chave = $1`,
    [MARCA],
  );
  return { pipeline, colunas: rows, porEtapa, contatos };
}

/** Cria as etapas que faltam, antes do Standby, para que "Contrato" seja o fechamento. */
async function criarColunasFaltantes(db: PoolClient, funil: Awaited<ReturnType<typeof lerFunil>>) {
  const { pipeline, colunas, porEtapa } = funil;
  const ordenadas = colunas.map((c) => c.id);
  for (const [i, titulo] of ETAPAS.entries()) {
    if (porEtapa.has(i)) continue;
    const id = `col-${pipeline.id}-${i}`;
    const standby = porEtapa.get(STANDBY);
    const posicao = i !== STANDBY && standby ? ordenadas.indexOf(standby.id) : ordenadas.length;
    ordenadas.splice(posicao, 0, id);
    const nome = titulo.toUpperCase();
    await db.query(
      `INSERT INTO crm_colunas (id, titulo, cor, ordem, pipeline_id) VALUES ($1,$2,$3,0,$4)`,
      [id, nome, CORES[i], pipeline.id],
    );
    porEtapa.set(i, { id, titulo: nome });
  }
  for (const [ordem, id] of ordenadas.entries()) {
    await db.query(`UPDATE crm_colunas SET ordem = $2 WHERE id = $1`, [id, ordem]);
  }
}

/** Grava o que o lead tem e o contato ainda não tem. */
async function completar(db: PoolClient, contatoId: string, l: Lead): Promise<void> {
  await db.query(
    `UPDATE crm_contatos
        SET valor_oportunidade = CASE WHEN TRIM(valor_oportunidade) = '' THEN $2 ELSE valor_oportunidade END,
            origem = CASE WHEN TRIM(origem) = '' THEN $3 ELSE origem END
      WHERE id = $1`,
    [contatoId, String(l.value || ''), l.channel ?? ''],
  );
  for (const [chave, valor] of [[MARCA, l.id], ['Produto', l.product], ['Cidade', l.origem]]) {
    if (!valor) continue;
    await db.query(
      `INSERT INTO crm_contato_campos (contato_id, chave, valor) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
      [contatoId, chave, valor],
    );
  }
  if (l.product) {
    await db.query(`INSERT INTO crm_contato_tags (contato_id, tag) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [contatoId, l.product]);
  }
  if (l.action) {
    await db.query(
      `INSERT INTO crm_contato_tarefas (id, contato_id, titulo, vencimento, status) VALUES ($1,$2,$3,$4,'pendente')
       ON CONFLICT DO NOTHING`,
      [`tar-${l.id}`, contatoId, l.action, l.actionDate ? dia(l.actionDate) : ''],
    );
  }
  for (const n of l.notes ?? []) {
    await db.query(
      `INSERT INTO crm_contato_notas (id, contato_id, texto, autor, criado_em) VALUES ($1,$2,$3,'Importado do backup',$4)
       ON CONFLICT DO NOTHING`,
      [n.id, contatoId, n.text, iso(n.at)],
    );
  }
}

async function criar(db: PoolClient, coluna: string, colunas: Map<number, { titulo: string }>, l: Lead): Promise<void> {
  const historico = l.history ?? [];
  const atualizado = Math.max(l.created, ...historico.map((h) => h.at), ...(l.notes ?? []).map((n) => n.at));
  await db.query(
    `INSERT INTO crm_contatos (id, coluna_id, nome, automacao_ativa, criado_em, atualizado_em)
     VALUES ($1,$2,$3,FALSE,$4,$5)`,
    [l.id, coluna, l.name, iso(l.created), iso(atualizado)],
  );
  await completar(db, l.id, l);
  // Mesmo texto que o Kanban grava ao mover um card, para o histórico ficar uniforme.
  for (const [i, h] of historico.entries()) {
    await db.query(
      `INSERT INTO crm_contato_timeline (id, contato_id, tipo, titulo, detalhe, em)
       VALUES ($1,$2,'kanban','Movido no Kanban',$3,$4)`,
      [`tl-${l.id}-${i}`, l.id, `Para a coluna "${colunas.get(h.s)!.titulo}"`, iso(h.at)],
    );
  }
}

async function importar(leads: Lead[], meta: number | undefined, args: string[]): Promise<void> {
  await inicializarBancoCrm();
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const funil = await lerFunil(db);
    const plano = planejar(leads, funil.contatos, args);
    console.log(`Funil principal: ${funil.pipeline.nome}`);
    mostrar(plano, new Map([...funil.porEtapa].map(([i, c]) => [i, c.titulo])));
    const faltam = ETAPAS.filter((_, i) => !funil.porEtapa.has(i));
    if (faltam.length) console.log(`Colunas a criar: ${faltam.join(', ')}`);

    if (!args.includes('--gravar')) {
      console.log('\nNada foi gravado. Repita com --gravar para importar.');
    } else if (plano.duvidas.length) {
      throw new Error('\nNada foi gravado: resolva os casos acima com --juntar ou --novo.');
    } else {
      await criarColunasFaltantes(db, funil);
      for (const { lead, contato } of plano.juntar) await completar(db, contato.id, lead);
      for (const lead of plano.criar) await criar(db, funil.porEtapa.get(lead.stage)!.id, funil.porEtapa, lead);
      if (meta && meta > 0) {
        await db.query(
          `INSERT INTO crm_config (chave, valor) VALUES ('dashboard_meta', $1::jsonb) ON CONFLICT (chave) DO NOTHING`,
          [JSON.stringify({ valor: meta })],
        );
      }
      console.log(`\nCompletados: ${plano.juntar.length}. Criados: ${plano.criar.length}.`);
    }
    await db.query(args.includes('--gravar') ? 'COMMIT' : 'ROLLBACK');
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    db.release();
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const caminho = args.find((a) => !a.startsWith('--'));
  if (!caminho) throw new Error('Informe o arquivo do backup (ou - para ler da entrada padrão).');
  const b = lerBackup(caminho);
  const arquivados = args.includes('--incluir-arquivados') ? (b.archived ?? []) : [];
  // Perdidos não têm coluna própria no protótipo: vão para Standby.
  const leads = [...b.leads, ...arquivados].map((l) => (l.lost ? { ...l, stage: STANDBY } : l));

  console.log(`Leads: ${leads.length} (arquivados ignorados: ${(b.archived?.length ?? 0) - arquivados.length})`);
  for (const [i, nome] of ETAPAS.entries()) {
    const da = leads.filter((l) => l.stage === i);
    const vgv = da.reduce((n, l) => n + (l.value || 0), 0);
    console.log(`  ${nome.padEnd(18)} ${String(da.length).padStart(3)}  R$ ${vgv.toLocaleString('pt-BR')}`);
  }
  for (const a of avisos(leads)) console.log(`Aviso: ${a}`);

  await importar(leads, b.target, args);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
