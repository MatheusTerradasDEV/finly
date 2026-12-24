# Preparar o banco Supabase

O esquema inicial está em [`supabase/migrations/20261001000000_initial_schema.sql`](supabase/migrations/20261001000000_initial_schema.sql), seguido por [`supabase/migrations/20261001010000_balance_and_purchase_updates.sql`](supabase/migrations/20261001010000_balance_and_purchase_updates.sql), [`supabase/migrations/20261017010000_purchase_items.sql`](supabase/migrations/20261017010000_purchase_items.sql), [`supabase/migrations/20261118000000_purchase_history.sql`](supabase/migrations/20261118000000_purchase_history.sql) e [`supabase/migrations/20261118010000_recurring_payments.sql`](supabase/migrations/20261118010000_recurring_payments.sql).

A migration `20261118010000_recurring_payments.sql` cria a tabela `transaction_payments`: cada mês de um lançamento recorrente passa a ter o próprio pagamento (e o saldo é ajustado ao pagar/desfazer). Recorrentes já marcados como pagos têm esse pagamento preservado na primeira ocorrência, sem alterar o saldo de novo.

A última migration garante a coluna `items` (pode ser executada mesmo que a anterior já tenha sido aplicada) e cria as funções `create_purchase_with_items` / `update_purchase_with_items`, que salvam compra, produtos e parcelas numa única transação. Compras com todas as parcelas pagas deixam de ser apagadas e passam a aparecer na página **Histórico**, de onde podem ser excluídas definitivamente.

As migrations criam o perfil vinculado a `auth.users`, categorias pessoais padrão, transações, compras e parcelas; ativam RLS e geram parcelas em uma única operação, distribuindo centavos restantes nas primeiras parcelas. Também atualizam o saldo quando lançamentos são pagos/reabertos e reconstroem parcelas com segurança ao editar uma compra. As funções usam a sessão autenticada, então o usuário não escolhe o `user_id` de destino.

A migration [`20261224000000_vehicles.sql`](supabase/migrations/20261224000000_vehicles.sql) cria os veículos e as manutenções e liga lançamentos a um veículo. Sem ela, só a página **Veículos** fica indisponível.

## Acesso somente para usuários administrados

O app oferece somente login e recuperação de senha, sem cadastro público. No Supabase Dashboard, abra **Authentication > Users > Add user** para criar cada conta autorizada. No projeto remoto, desative **Allow new users to sign up** em **Authentication > Settings**. A configuração local em `supabase/config.toml` também mantém `enable_signup = false` ao sincronizar configurações com a CLI. Depois que o usuário existir no Supabase Auth, execute o SQL de carga inicial correspondente no SQL Editor.

## Aplicar

No Supabase Dashboard, abra **SQL Editor** e execute os arquivos de `supabase/migrations`, em ordem. Também é possível aplicar migrations pela Supabase CLI após autenticar e vincular o projeto (`supabase link --project-ref fclivceazduqvsvprhqj`) e executar `supabase db push` com a senha correta do banco.

Escolha um método de aplicação. Se executar pelo SQL Editor, não aplique a mesma migration novamente pela CLI sem primeiro registrar/alinhar o histórico de migrations.

## Aplicação web

Use somente a URL do projeto e a chave pública `anon`/publishable no frontend. Nunca coloque a chave `service_role`/secret nem a senha do PostgreSQL em variáveis `VITE_*`, pois elas ficam disponíveis no navegador. O exemplo de variáveis está em `.env.example`.

## Assistente financeiro

A função autenticada está em `supabase/functions/finance-assistant`. Para habilitá-la, defina `OPENAI_API_KEY` nos secrets de Edge Functions do projeto e publique com `supabase functions deploy finance-assistant`. Opcionalmente, defina `OPENAI_MODEL`; o padrão atual é `gpt-6-astra`. A função consulta o banco usando o JWT do usuário e as políticas RLS, e só envia os dados à OpenAI quando a pessoa aceita o aviso no app e faz uma pergunta. A chave fica somente no servidor.
