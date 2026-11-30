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

Junta os leads no funil principal do CRM, criando as colunas que faltarem. Sem `--gravar`
só mostra o plano:

    docker exec -i sanjasmart_app node dist/importar-backup-crm.js - < backup.json

- **Mesmo nome:** o contato existente recebe o que está vazio (valor, canal, produto,
  cidade, notas, próxima ação). Etapa, nome e telefone não mudam.
- **Nome parecido:** a gravação fica travada até decidir cada caso com
  `--juntar=<idDoBackup>:<idDoContato>` ou `--novo=<idDoBackup>` (o plano mostra os dois).
- **Sem parecido:** o lead é criado.

Revisado o plano, repita o comando acrescentando as decisões e `--gravar`. Rodar de novo não
duplica. O backup tem dados de clientes: não versionar.
