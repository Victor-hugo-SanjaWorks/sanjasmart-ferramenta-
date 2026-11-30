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

## Importar backup do protótipo (SanjaSmartLocal)

Cria o funil "Comercial Sanja Smart" com as 7 etapas e importa os leads. Sem `--gravar`
só mostra o resumo. Rodar de novo não duplica nem sobrescreve leads já importados.

    docker exec -i sanjasmart_app node dist/importar-backup-crm.js - < backup.json
    docker exec -i sanjasmart_app node dist/importar-backup-crm.js - --gravar < backup.json

O Growth Command Center lê só o funil principal: depois de importar, marque "Comercial Sanja
Smart" como principal no CRM (os novos contatos do WhatsApp passam a entrar em "Qualificados").

O backup tem dados de clientes: não versionar.
