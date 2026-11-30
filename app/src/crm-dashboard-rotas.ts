/**
 * Rotas da API de Dashboard Comercial / BI.
 */
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { obterUsuarioDaSessao } from './auth-minasplaca.js';
import { obterDadosComerciais, salvarMetaComercial } from './crm-dashboard-store.js';
import {
  CAMPO_ARQUIVADO,
  CAMPO_PERDIDO,
  LeadInvalido,
  anotarLead,
  atualizarLead,
  criarLead,
  moverLead,
  sinalizarLead,
  validarEtapa,
  validarLead,
} from './crm-funil-comercial.js';

async function exigirAuth(req: FastifyRequest, reply: FastifyReply) {
  const u = await obterUsuarioDaSessao(req);
  if (!u) {
    reply.code(401).send({ ok: false, erro: 'Nao autenticado' });
    return null;
  }
  return u;
}

export async function rotasCrmDashboard(app: FastifyInstance): Promise<void> {
  app.get('/api/crm/dashboard-comercial', async (req, reply) => {
    if (!(await exigirAuth(req, reply))) return;
    try {
      const data = await obterDadosComerciais();
      return reply.send({ ok: true, data });
    } catch (err) {
      console.error('[crm-dashboard] Erro ao obter dados comerciais:', err);
      return reply.code(500).send({ ok: false, erro: 'Erro ao consolidar dados comerciais' });
    }
  });

  app.put<{ Body: { valor?: number } }>('/api/crm/dashboard-comercial/meta', async (req, reply) => {
    if (!(await exigirAuth(req, reply))) return;
    const valor = Number(req.body?.valor);
    if (!Number.isFinite(valor) || valor <= 0) {
      return reply.code(400).send({ ok: false, erro: 'Informe uma meta maior que zero' });
    }
    await salvarMetaComercial(valor);
    return reply.send({ ok: true });
  });

  rotasDoPipeline(app);
}

type Corpo = Record<string, unknown>;

function rotasDoPipeline(app: FastifyInstance): void {
  const base = '/api/crm/pipeline-comercial/leads';
  const rota = (
    metodo: 'post' | 'put',
    caminho: string,
    fn: (id: string, corpo: Corpo, autor: string) => Promise<unknown>,
  ) => {
    app[metodo]<{ Params: { id?: string }; Body: Corpo }>(base + caminho, async (req, reply) => {
      const u = await exigirAuth(req, reply);
      if (!u) return;
      try {
        const id = await fn(req.params.id ?? '', req.body ?? {}, u.nome);
        return reply.send({ ok: true, id: typeof id === 'string' ? id : req.params.id });
      } catch (err) {
        if (err instanceof LeadInvalido) return reply.code(400).send({ ok: false, erro: err.message });
        console.error('[pipeline] Erro ao gravar lead:', err);
        return reply.code(500).send({ ok: false, erro: 'Não foi possível salvar.' });
      }
    });
  };

  rota('post', '', (_id, c) => criarLead(validarLead(c)));
  rota('put', '/:id', (id, c) => atualizarLead(id, validarLead(c)));
  rota('put', '/:id/etapa', async (id, c) => {
    const etapa = Number(c.stage);
    validarEtapa(etapa);
    await moverLead(id, etapa);
  });
  rota('post', '/:id/notas', (id, c, autor) => anotarLead(id, String(c.text ?? ''), autor));
  rota('put', '/:id/perdido', (id, c) => sinalizarLead(id, CAMPO_PERDIDO, c.ligado !== false));
  rota('put', '/:id/arquivado', (id, c) => sinalizarLead(id, CAMPO_ARQUIVADO, c.ligado !== false));
}
