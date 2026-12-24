# Finly

Aplicação de finanças pessoais feita com React, TypeScript, Vite, Tailwind CSS e Supabase.

## Rodar localmente

1. Instale Node.js 20.19+ (ou 22.12+).
2. Execute `npm install`.
3. Configure `.env.local` com a URL e a chave pública do Supabase. Nunca use uma chave `service_role`/secret no navegador.
4. Aplique as migrations descritas em [SUPABASE_SETUP.md](SUPABASE_SETUP.md).
5. Execute `npm run dev`.

## O que já funciona

- Cadastro, login, logout e recuperação de senha pelo Supabase Auth.
- Início com saldo atual, receitas, despesas, quanto falta pagar, gráfico de evolução e gastos por categoria.
- Compras à vista ou parceladas, com criação, edição e exclusão; alterações no cronograma acontecem de forma atômica no banco.
- **Contas do mês**: parcelas, despesas e receitas em uma só tela, sempre por data de vencimento, com total, pago e em aberto.
- Receitas e despesas pontuais ou recorrentes.
- **Veículos** (moto e carro): manutenções por km, aviso da próxima troca e débitos (IPVA, licenciamento, multas) ligados a Contas do mês.
- Categorias pessoais editáveis.
- Projeção de seis meses e simulador de compra sem salvar dados.
- Assistente financeiro com consulta autenticada; requer configurar `OPENAI_API_KEY` nos secrets da Edge Function.
- Layout responsivo para desktop e celular.

O cálculo de projeção parte do saldo atual cadastrado e soma somente movimentações ainda pendentes. Ao marcar um lançamento como pago ou reabri-lo, o saldo atual é ajustado pelo banco.

O assistente envia sua pergunta e os registros financeiros necessários à OpenAI somente após consentimento explícito no app. Ele consulta os dados do usuário pelo cliente Supabase com RLS e mantém a chave de IA no servidor. Veja [SUPABASE_SETUP.md](SUPABASE_SETUP.md) para publicar a função.

## App Android

O workflow **App Android** gera um `Finly.apk` assinado a cada mudança no app enviada à branch `main` e publica em **Releases**. Requer Android 8 ou superior. Guarde uma cópia da pasta local `.android-key`: sem essa chave, novas versões não instalam por cima da antiga.

O workflow **Manter Supabase ativo** consulta o banco uma vez por semana (segunda-feira) para evitar a pausa por inatividade do plano gratuito.
