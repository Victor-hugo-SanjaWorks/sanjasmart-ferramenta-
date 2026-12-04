# sanjasmart — instancia IA (clone do Tilit)

Instancia isolada por cliente: codigo proprio nesta pasta, banco `sanjasmart`
no tilit_postgres, Redis DB 3, collection Qdrant `sanjasmart_conhecimento`.
Infra (postgres/redis/qdrant/directus) compartilhada com o Tilit.

- URL: https://sanjasmart.ia.sanjaworks.com (local: http://IP:8111)
- Subir: `docker compose up -d --build`
- Licenca de IA: painel-master-ti, instance_name `sanjasmart-principal`
- Master (licenca IA): https://ia.sanjaworks.com/admin
- Prompt do cliente: edite `prompt-cliente.txt` e reinicie o app
- Pendencias ao ativar: DNS do dominio, instancia Evolution real, conta Chatwoot no .env

## Pipeline comercial

Comercial > Dashboard abre no Pipeline, o quadro de leads do time de vendas; o menu lateral dela
leva aos indicadores (Overview, Funil, Performance, Growth, Forecast) e ao SEO. Tudo usa o funil
"Comercial Sanja Smart", separado do funil principal: os contatos que chegam pelo WhatsApp não
entram no quadro (o CRM antigo continua em `/crm/`). Internamente a aba se chama `crm`, que é a
chave das permissões dos usuários; `?aba=dashboard` continua funcionando.

O lead guarda o telefone do cliente (campo opcional, 8 a 15 dígitos). O campo de busca no topo do Pipeline
acha o lead pelo nome (sem diferenciar acento) ou pelo telefone, inclusive os perdidos.

### Importar backup do protótipo (SanjaSmartLocal)

Sem `--gravar` só mostra o resumo. Rodar de novo não duplica nem sobrescreve leads já importados.
Não marque esse funil como principal.

    docker exec -i sanjasmart_app node dist/importar-backup-crm.js - < backup.json
    docker exec -i sanjasmart_app node dist/importar-backup-crm.js - --gravar < backup.json

O backup tem dados de clientes: não versionar.
