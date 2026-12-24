import { supabase } from '../lib/supabase'
import type { Category, Installment, Purchase, PurchaseItem, Transaction, TransactionPayment, Vehicle, VehicleMaintenance, WorkspaceData } from '../types'

function client() {
  if (!supabase) throw new Error('Conexão com o Supabase não configurada.')
  return supabase
}

export async function loadWorkspace(userId: string): Promise<WorkspaceData> {
  const db = client()
  const [profile, categories, transactions, installments, purchases, payments, vehicles, maintenances] = await Promise.all([
    db.from('profiles').select('*').eq('id', userId).single(),
    db.from('categories').select('*').order('name'),
    db.from('transactions').select('*, category:categories(*)').order('transaction_date', { ascending: false }),
    db.from('installments').select('*, purchase:purchases(name,category_id,category:categories(*))').order('due_date'),
    db.from('purchases').select('*').order('created_at', { ascending: false }),
    db.from('transaction_payments').select('*'),
    db.from('vehicles').select('*').order('created_at'),
    db.from('vehicle_maintenances').select('*').order('service_date', { ascending: false }).order('odometer_km', { ascending: false }),
  ])
  // Sem a migration de pagamentos mensais o app continua funcionando, só sem o controle mês a mês.
  const paymentsAvailable = !payments.error
  if (payments.error && !isMissingTable(payments.error)) throw payments.error
  const vehiclesAvailable = !vehicles.error && !maintenances.error
  for (const result of [vehicles, maintenances]) if (result.error && !isMissingTable(result.error)) throw result.error
  for (const result of [profile, categories, transactions, installments, purchases]) if (result.error) throw result.error
  return {
    profile: profile.data,
    categories: categories.data as Category[],
    transactions: transactions.data as Transaction[],
    installments: installments.data as Installment[],
    purchases: (purchases.data ?? []) as Purchase[],
    payments: (paymentsAvailable ? payments.data ?? [] : []) as TransactionPayment[],
    paymentsAvailable,
    vehicles: (vehiclesAvailable ? vehicles.data ?? [] : []) as Vehicle[],
    maintenances: (vehiclesAvailable ? maintenances.data ?? [] : []) as VehicleMaintenance[],
    vehiclesAvailable,
  }
}

export type PurchaseInput = { name: string; items: PurchaseItem[]; total: number; count: number; date: string; categoryId: string | null; notes: string | null }
type DbError = { code?: string; message?: string }

// PGRST202: a função RPC ainda não existe (migration não aplicada). PGRST204/42703: coluna inexistente.
const isMissingFunction = (error: DbError) => error.code === 'PGRST202' || /could not find the function/i.test(error.message ?? '')
const isMissingTable = (error: DbError) => error.code === 'PGRST205' || error.code === '42P01' || /could not find the table|does not exist/i.test(error.message ?? '')
const isMissingColumn = (error: DbError) => error.code === 'PGRST204' || error.code === '42703' || /column .*items/i.test(error.message ?? '')

const purchaseParams = (input: PurchaseInput) => ({
  p_name: input.name,
  p_total_amount: input.total,
  p_installments_count: input.count,
  p_first_due_date: input.date,
  p_category_id: input.categoryId,
  p_notes: input.notes,
})

async function saveItemsLegacy(id: string, items: PurchaseItem[]) {
  const { error } = await client().from('purchases').update({ items }).eq('id', id)
  // Sem a coluna `items` a compra continua válida; apenas a lista de produtos não é guardada.
  if (error && !isMissingColumn(error)) throw error
}

/** Cria a compra, os produtos e as parcelas numa única transação (com fallback para bancos sem a migration nova). */
export async function createPurchase(input: PurchaseInput) {
  const db = client()
  const { data, error } = await db.rpc('create_purchase_with_items', { ...purchaseParams(input), p_items: input.items })
  if (!error) return data as string
  if (!isMissingFunction(error)) throw error
  const legacy = await db.rpc('create_purchase_with_installments', purchaseParams(input))
  if (legacy.error) throw legacy.error
  await saveItemsLegacy(legacy.data as string, input.items)
  return legacy.data as string
}

export async function updatePurchase(id: string, input: PurchaseInput) {
  const db = client()
  const { error } = await db.rpc('update_purchase_with_items', { p_purchase_id: id, ...purchaseParams(input), p_items: input.items })
  if (!error) return
  if (!isMissingFunction(error)) throw error
  const legacy = await db.rpc('update_purchase_with_installments', { p_purchase_id: id, ...purchaseParams(input) })
  if (legacy.error) throw legacy.error
  await saveItemsLegacy(id, input.items)
}

export async function createTransaction(input: Omit<Transaction, 'id' | 'category' | 'user_id'>, userId: string) {
  const { error } = await client().from('transactions').insert({ ...input, user_id: userId })
  if (error) throw error
}

export async function updateTransaction(id: string, input: Omit<Transaction, 'id' | 'category' | 'user_id'>) {
  const { error } = await client().from('transactions').update(input).eq('id', id)
  if (error) throw error
}

export async function deleteTransaction(id: string) {
  const { error } = await client().from('transactions').delete().eq('id', id)
  if (error) throw error
}

/** Retorna o nome da compra quando a parcela paga foi a última (a compra vai para o histórico). */
export async function setInstallmentStatus(item: Installment) {
  const { error } = await client().from('installments').update({ status: item.status === 'paid' ? 'pending' : 'paid' }).eq('id', item.id)
  if (error) throw error
  if (item.status === 'pending') return finishedPurchaseName(item.purchase_id)
  return false
}

export async function markInstallmentsPaid(ids: string[]) {
  if (!ids.length) return [] as string[]
  const { data: selected, error: selectedError } = await client().from('installments').select('purchase_id').in('id', ids).eq('status', 'pending')
  if (selectedError) throw selectedError
  const { error } = await client().from('installments').update({ status: 'paid' }).in('id', ids).eq('status', 'pending')
  if (error) throw error
  const finished: string[] = []
  for (const purchaseId of [...new Set((selected ?? []).map((item) => item.purchase_id))]) {
    const name = await finishedPurchaseName(purchaseId)
    if (name) finished.push(name)
  }
  return finished
}

export type BillsToPay = { installmentIds: string[]; transactionIds: string[]; occurrences: { tx: Transaction; date: string }[] }
/**
 * Paga várias contas de uma vez: parcelas, avulsos e meses de recorrentes. Retorna as compras quitadas.
 * Só mexe no que ainda está pendente, então repetir depois de uma falha no meio não paga nada em dobro.
 */
export async function payBills({ installmentIds, transactionIds, occurrences }: BillsToPay, userId: string) {
  if (occurrences.length) {
    const rows = occurrences.map(({ tx, date }) => ({ transaction_id: tx.id, user_id: userId, occurrence_date: date, amount: tx.amount }))
    const { error } = await client().from('transaction_payments').upsert(rows, { onConflict: 'transaction_id,occurrence_date', ignoreDuplicates: true })
    if (error) throw error
  }
  if (transactionIds.length) {
    const { error } = await client().from('transactions').update({ status: 'paid' }).in('id', transactionIds).eq('status', 'pending')
    if (error) throw error
  }
  return markInstallmentsPaid(installmentIds)
}

// Compras quitadas não são mais apagadas: elas permanecem no banco e aparecem no histórico.
async function finishedPurchaseName(purchaseId: string): Promise<string | false> {
  const db = client()
  const { count, error: countError } = await db.from('installments').select('id', { count: 'exact', head: true }).eq('purchase_id', purchaseId).eq('status', 'pending')
  if (countError) throw countError
  if ((count ?? 0) > 0) return false
  const { data: purchase, error } = await db.from('purchases').select('name').eq('id', purchaseId).maybeSingle()
  if (error) throw error
  return purchase?.name ?? false
}

/** Marca como paga uma ocorrência (um mês) de um lançamento recorrente. */
export async function payOccurrence(tx: Transaction, occurrenceDate: string, userId: string) {
  const { error } = await client().from('transaction_payments').insert({ transaction_id: tx.id, user_id: userId, occurrence_date: occurrenceDate, amount: tx.amount })
  if (error) throw isMissingTable(error) ? new Error('Aplique a migration 20261118010000_recurring_payments.sql no Supabase para controlar os pagamentos mês a mês.') : error
}

export async function unpayOccurrence(paymentId: string) {
  const { error } = await client().from('transaction_payments').delete().eq('id', paymentId)
  if (error) throw error
}

/** Para de repetir a série a partir da ocorrência informada (as anteriores continuam no histórico). */
export async function endRecurrence(tx: Transaction, fromDate: string) {
  const previous = new Date(`${fromDate}T12:00:00`)
  previous.setDate(previous.getDate() - 1)
  const end = `${previous.getFullYear()}-${String(previous.getMonth() + 1).padStart(2, '0')}-${String(previous.getDate()).padStart(2, '0')}`
  const { error } = await client().from('transactions').update({ recurrence_end_date: end }).eq('id', tx.id)
  if (error) throw error
}

export async function setTransactionStatus(item: Transaction) {
  const { error } = await client().from('transactions').update({ status: item.status === 'paid' ? 'pending' : 'paid' }).eq('id', item.id)
  if (error) throw error
}

export async function updateBalance(userId: string, balance: number) {
  const { error } = await client().from('profiles').update({ current_balance: balance }).eq('id', userId)
  if (error) throw error
}

export async function saveCategory(input: Pick<Category, 'name' | 'icon' | 'color'>, userId: string, id?: string) {
  const query = id
    ? client().from('categories').update(input).eq('id', id)
    : client().from('categories').insert({ ...input, user_id: userId })
  const { error } = await query
  if (error) throw error
}

export async function deleteCategory(id: string) {
  const { error } = await client().from('categories').delete().eq('id', id)
  if (error) throw error
}

/** Exclui definitivamente compras e, por cascata, todas as parcelas vinculadas. */
export async function deletePurchases(ids: string[]) {
  if (!ids.length) return
  const { error } = await client().from('purchases').delete().in('id', ids)
  if (error) throw error
}

export const deletePurchase = (id: string) => deletePurchases([id])
