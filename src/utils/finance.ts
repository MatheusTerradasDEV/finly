import type { Installment, Recurrence, Status, Transaction, TransactionPayment } from '../types'

export const currency = (value: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value)
export const monthLabel = (date: Date, short = false) => new Intl.DateTimeFormat('pt-BR', { month: short ? 'short' : 'long', year: 'numeric' }).format(date)
export const localDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
export const monthKey = (date: Date | string) => {
  const d = typeof date === 'string' ? new Date(`${date}T12:00:00`) : date
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
export const dateFromMonth = (year: number, month: number) => new Date(year, month, 1, 12)
export const formatDate = (date: string) => new Intl.DateTimeFormat('pt-BR').format(new Date(`${date}T12:00:00`))
export const todayKey = () => localDate(new Date())

export function monthRange(date: Date) {
  const start = new Date(date.getFullYear(), date.getMonth(), 1, 12)
  const end = new Date(date.getFullYear(), date.getMonth() + 1, 0, 12)
  return { start, end, key: monthKey(date) }
}

export function addMonthsClamped(date: Date, months: number) {
  const target = new Date(date.getFullYear(), date.getMonth() + months, 1, 12)
  target.setDate(Math.min(date.getDate(), new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate()))
  return target
}

function advance(date: Date, interval: Recurrence, count: number) {
  if (interval === 'weekly') return new Date(date.getFullYear(), date.getMonth(), date.getDate() + (7 * count), 12)
  if (interval === 'yearly') {
    const year = date.getFullYear() + count
    return new Date(year, date.getMonth(), Math.min(date.getDate(), new Date(year, date.getMonth() + 1, 0).getDate()), 12)
  }
  return addMonthsClamped(date, count)
}

export const paymentKey = (transactionId: string, date: string) => `${transactionId}|${date}`

/** Uma ocorrência concreta de um lançamento: a única, se for avulso, ou a de cada período, se for recorrente. */
export interface Occurrence {
  key: string
  tx: Transaction
  date: string
  amount: number
  type: 'income' | 'expense'
  status: Status
  recurring: boolean
  isFirst: boolean
  payment?: TransactionPayment
}

export interface PaymentIndex { map: Map<string, TransactionPayment>; available: boolean }
export const indexPayments = (payments: TransactionPayment[], available = true): PaymentIndex =>
  ({ map: new Map(payments.map((item) => [paymentKey(item.transaction_id, item.occurrence_date), item])), available })

/**
 * Gera as ocorrências entre `from` e `until` (inclusive).
 * Recorrentes têm status próprio por ocorrência (tabela transaction_payments); avulsos usam o status do lançamento.
 */
export function occurrencesBetween(transactions: Transaction[], payments: PaymentIndex, from: Date, until: Date): Occurrence[] {
  const fromKey = localDate(from)
  const untilKey = localDate(until)
  const result: Occurrence[] = []
  for (const tx of transactions) {
    const build = (date: string, isFirst: boolean): Occurrence => {
      const payment = payments.map.get(paymentKey(tx.id, date))
      const status: Status = !tx.recurring ? tx.status : payments.available ? (payment ? 'paid' : 'pending') : (isFirst ? tx.status : 'pending')
      return { key: `${tx.id}|${date}`, tx, date, amount: Number(payment?.amount ?? tx.amount), type: tx.type, status, recurring: tx.recurring, isFirst, payment }
    }
    if (tx.transaction_date >= fromKey && tx.transaction_date <= untilKey) result.push(build(tx.transaction_date, true))
    if (!tx.recurring || !tx.recurrence_interval) continue
    const first = new Date(`${tx.transaction_date}T12:00:00`)
    for (let count = 1; count < 1200; count++) {
      const date = localDate(advance(first, tx.recurrence_interval, count))
      if (date > untilKey || (tx.recurrence_end_date && date > tx.recurrence_end_date)) break
      if (date >= fromKey) result.push(build(date, false))
    }
  }
  return result
}

export const monthOccurrences = (transactions: Transaction[], payments: PaymentIndex, month: Date) => {
  const { start, end } = monthRange(month)
  return occurrencesBetween(transactions, payments, start, end)
}

/** Avulsos pendentes com data passada. Recorrentes nunca ficam "atrasados": cada mês é cobrado no seu mês. */
export const isOverdue = (item: Pick<Occurrence, 'status' | 'recurring' | 'date'>) => item.status === 'pending' && !item.recurring && item.date < todayKey()

export const recurrenceLabel = (tx: Transaction) => {
  if (!tx.recurring || !tx.recurrence_interval) return ''
  const day = Number(tx.transaction_date.slice(8, 10))
  if (tx.recurrence_interval === 'weekly') return `Semanal · toda ${new Intl.DateTimeFormat('pt-BR', { weekday: 'long' }).format(new Date(`${tx.transaction_date}T12:00:00`))}`
  if (tx.recurrence_interval === 'yearly') return `Anual · todo ${new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'long' }).format(new Date(`${tx.transaction_date}T12:00:00`))}`
  return `Mensal · todo dia ${day}`
}

export function calculateProjection(balance: number, transactions: Transaction[], installments: Installment[], months: number, start = new Date(), payments: PaymentIndex = indexPayments([])) {
  // Começa no 1º dia do mês atual: um recorrente deste mês ainda não pago continua "a pagar", mesmo com o dia já passado.
  const beginning = new Date(start.getFullYear(), start.getMonth(), 1, 12)
  const end = new Date(start.getFullYear(), start.getMonth() + months, 0, 12)
  const occurrences = occurrencesBetween(transactions, payments, beginning, end)
  let running = balance
  const result: { date: Date; label: string; income: number; expenses: number; balance: number }[] = []
  for (let index = 0; index < months; index++) {
    const date = new Date(start.getFullYear(), start.getMonth() + index, 1, 12)
    const key = monthKey(date)
    const inMonth = occurrences.filter((item) => monthKey(item.date) === key)
    const due = installments.filter((item) => monthKey(item.due_date) === key)
    const sum = (rows: { amount: number }[]) => rows.reduce((total, row) => total + Number(row.amount), 0)
    const income = sum(inMonth.filter((item) => item.type === 'income'))
    const expenses = sum(inMonth.filter((item) => item.type === 'expense')) + sum(due)
    const cashIn = sum(inMonth.filter((item) => item.type === 'income' && item.status === 'pending'))
    const cashOut = sum(inMonth.filter((item) => item.type === 'expense' && item.status === 'pending')) + sum(due.filter((item) => item.status === 'pending'))
    running += cashIn - cashOut
    result.push({ date, label: monthLabel(date), income, expenses, balance: running })
  }
  return result
}

/** Um item do mês, seja parcela de compra ou lançamento. Sempre pertence ao mês do vencimento. */
export interface MonthEntry {
  key: string
  kind: 'installment' | 'expense' | 'income'
  title: string
  detail: string
  date: string
  amount: number
  paid: boolean
  overdue: boolean
  installment?: Installment
  occurrence?: Occurrence
}

export const entryFromInstallment = (item: Installment): MonthEntry => ({
  key: `i-${item.id}`, kind: 'installment', title: item.purchase?.name ?? 'Compra', detail: `Parcela ${item.installment_number}/${item.total_installments}`,
  date: item.due_date, amount: Number(item.amount), paid: item.status === 'paid', overdue: item.status === 'pending' && item.due_date < todayKey(), installment: item,
})
export const entryFromOccurrence = (item: Occurrence): MonthEntry => ({
  key: `o-${item.key}`, kind: item.type, title: item.tx.description, detail: item.tx.category?.name ?? 'Sem categoria',
  date: item.date, amount: item.amount, paid: item.status === 'paid', overdue: isOverdue(item), occurrence: item,
})

const cents = (value: number) => Math.round(value * 100)
export const sumEntries = (rows: { amount: number }[]) => rows.reduce((total, row) => total + cents(Number(row.amount)), 0) / 100
function totalsOf(rows: MonthEntry[]) {
  const total = sumEntries(rows)
  const paid = sumEntries(rows.filter((row) => row.paid))
  return { total, paid, open: (cents(total) - cents(paid)) / 100, count: rows.length, openCount: rows.filter((row) => !row.paid).length }
}

/**
 * Fonte única dos números do mês, usada no Início e em Contas do mês.
 * Inclui compras já quitadas: total = pago + falta pagar, sempre por data de vencimento.
 */
export function monthSummary(transactions: Transaction[], installments: Installment[], month: Date, payments: PaymentIndex) {
  const key = monthKey(month)
  const entries = [
    ...installments.filter((item) => monthKey(item.due_date) === key).map(entryFromInstallment),
    ...monthOccurrences(transactions, payments, month).map(entryFromOccurrence),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title))
  const bills = entries.filter((item) => item.kind !== 'income')
  return {
    entries,
    bills: totalsOf(bills),
    installments: totalsOf(bills.filter((item) => item.kind === 'installment')),
    expenses: totalsOf(bills.filter((item) => item.kind === 'expense')),
    income: totalsOf(entries.filter((item) => item.kind === 'income')),
  }
}
