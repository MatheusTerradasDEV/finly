import { useState, type FormEvent } from 'react'
import { ArrowRight, Car, ChevronDown, Motorbike, Pencil, Plus, Trash2, Wrench } from 'lucide-react'
import { deleteTransaction } from '../services/finance'
import { addCharge, addMaintenance, addRecurringCharge, deleteMaintenance, deleteVehicle, saveVehicle, updateMaintenance, updateVehicleKm, type ChargeInput, type ExpenseOption, type MaintenanceInput, type RecurringChargeInput, type VehicleInput } from '../services/vehicles'
import type { MaintenanceKind, Transaction, Vehicle, VehicleCharge, VehicleKind, VehicleMaintenance, WorkspaceData } from '../types'
import { addMonthsClamped, currency, entryFromOccurrence, formatDate, localDate, occurrencesBetween, sumEntries, todayKey, type Occurrence, type PaymentIndex } from '../utils/finance'
import { BottomSheet, ConfirmDialog, EmptyState, EntryRow, ModalFrame, moneyInput, parseMoney, Segmented, shortDate } from './ui'

const SOON_KM = 500
const SOON_DAYS = 15

const maintenanceKinds: [MaintenanceKind, string][] = [['oil', 'Troca de óleo'], ['filter', 'Filtros'], ['tires', 'Pneus'], ['brakes', 'Freios'], ['chain', 'Relação / corrente'], ['battery', 'Bateria'], ['review', 'Revisão'], ['other', 'Outro serviço']]
const chargeKinds: [VehicleCharge, string][] = [['ipva', 'IPVA'], ['licensing', 'Licenciamento'], ['fine', 'Multa'], ['insurance', 'Seguro'], ['other', 'Outra taxa']]
const km = (value: number) => `${new Intl.NumberFormat('pt-BR').format(value)} km`
const parseKm = (value: string) => value.trim() ? Number(value.replace(/\D/g, '')) : Number.NaN
const kmInput = (value: number | null | undefined) => value == null ? '' : new Intl.NumberFormat('pt-BR').format(value)
const maskKm = (value: string) => { const digits = value.replace(/\D/g, '').slice(0, 7); return digits ? kmInput(Number(digits)) : '' }
const VehicleIcon = ({ kind, size }: { kind: VehicleKind; size: number }) => kind === 'motorcycle' ? <Motorbike size={size} /> : <Car size={size} />

type Reminder = { item: VehicleMaintenance; state: 'late' | 'soon' | 'ok'; text: string; left: number }
/** Próximo serviço de cada tipo, a partir do registro mais recente. */
function remindersFor(vehicle: Vehicle, history: VehicleMaintenance[]): Reminder[] {
  const latest = new Map<string, VehicleMaintenance>()
  history.forEach((item) => { const key = item.kind === 'other' ? item.title.toLowerCase() : item.kind; if (!latest.has(key)) latest.set(key, item) })
  const order = { late: 0, soon: 1, ok: 2 }
  return [...latest.values()].filter((item) => item.next_km != null || item.next_date).map((item): Reminder => {
    const kmLeft = item.next_km != null ? item.next_km - vehicle.current_km : null
    const daysLeft = item.next_date ? Math.round((new Date(`${item.next_date}T12:00:00`).getTime() - new Date(`${todayKey()}T12:00:00`).getTime()) / 86400000) : null
    const late = (kmLeft != null && kmLeft <= 0) || (daysLeft != null && daysLeft <= 0)
    const soon = (kmLeft != null && kmLeft <= SOON_KM) || (daysLeft != null && daysLeft <= SOON_DAYS)
    const parts = [
      kmLeft == null ? '' : kmLeft < 0 ? `passou ${km(-kmLeft)}` : kmLeft === 0 ? 'chegou a hora' : `faltam ${km(kmLeft)}`,
      item.next_date ? `${daysLeft! < 0 ? 'venceu' : 'até'} ${shortDate(item.next_date)}` : '',
    ]
    const total = (from: string, to: string) => new Date(`${to}T12:00:00`).getTime() - new Date(`${from}T12:00:00`).getTime()
    const shares = [
      kmLeft != null ? kmLeft / (item.next_km! - item.odometer_km) : 1,
      item.next_date ? total(todayKey(), item.next_date) / total(item.service_date, item.next_date) : 1,
    ]
    const left = Math.round(Math.min(1, Math.max(0, Math.min(...shares))) * 100)
    return { item, left, state: late ? 'late' : soon ? 'soon' : 'ok', text: parts.filter(Boolean).join(' · ') }
  }).sort((a, b) => order[a.state] - order[b.state] || a.left - b.left)
}

/** Quanto resta do intervalo até a próxima manutenção. */
function Gauge({ left, late }: { left: number; late: boolean }) {
  const length = 2 * Math.PI * 27
  return <svg className="vehicle-gauge" viewBox="0 0 64 64" role="img" aria-label={late ? 'Prazo vencido' : `Resta ${left}% do intervalo`}><circle cx="32" cy="32" r="27" /><circle className="vehicle-gauge-value" cx="32" cy="32" r="27" strokeDasharray={length} strokeDashoffset={late ? 0 : length * (1 - left / 100)} transform="rotate(-90 32 32)" /><text x="32" y="37" textAnchor="middle">{late ? '!' : `${left}%`}</text></svg>
}

type Dialog = { type: 'vehicle'; vehicle: Vehicle | null } | { type: 'km' } | { type: 'charge' } | { type: 'maintenance'; item: VehicleMaintenance | null } | null
type Act = (action: () => Promise<unknown>, message: string) => Promise<boolean>

export default function VehiclesPage({ data, payments, userId, busy, act, onToggle, onEdit }: { data: WorkspaceData; payments: PaymentIndex; onEdit: (tx: Transaction) => void; userId: string; busy: boolean; act: Act; onToggle: (item: Occurrence) => void }) {
  const [selectedId, setSelectedId] = useState('')
  const [dialog, setDialog] = useState<Dialog>(null)
  const [detail, setDetail] = useState<VehicleMaintenance | null>(null)
  const [confirm, setConfirm] = useState<'vehicle' | VehicleMaintenance | null>(null)
  const [tab, setTab] = useState<'care' | 'bills'>('care')
  const [showAll, setShowAll] = useState(false)
  const [showPaid, setShowPaid] = useState(false)
  const [openSeries, setOpenSeries] = useState('')
  const [removingSeries, setRemovingSeries] = useState<Transaction | null>(null)
  const vehicle = data.vehicles.find((item) => item.id === selectedId) ?? data.vehicles[0]
  const transport = data.categories.find((item) => item.name.toLowerCase() === 'transporte')?.id ?? null
  const close = () => setDialog(null)
  const run = async (action: () => Promise<unknown>, message: string) => { if (await act(action, message)) close() }

  if (!data.vehiclesAvailable) return <><header className="m-heading"><h1>Veículos</h1></header><EmptyState icon={Motorbike} title="Falta preparar o banco" text="Execute o arquivo supabase/migrations/20261224000000_vehicles.sql no SQL Editor do Supabase e recarregue esta página." /></>

  const history = data.maintenances.filter((item) => item.vehicle_id === vehicle?.id)
  const transactions = data.transactions.filter((tx) => vehicle && tx.vehicle_id === vehicle.id)
  const costOf = (item: VehicleMaintenance) => Number(data.transactions.find((tx) => tx.id === item.transaction_id)?.amount ?? item.cost ?? 0)
  const toOccurrence = (tx: Transaction): Occurrence => ({ key: tx.id, tx, date: tx.transaction_date, amount: Number(tx.amount), type: tx.type, status: tx.status, recurring: false, isFirst: true })
  const charges = transactions.filter((tx) => tx.vehicle_charge !== 'maintenance' && !tx.recurring).map((tx) => ({ occurrence: toOccurrence(tx), entry: entryFromOccurrence(toOccurrence(tx)) })).sort((a, b) => a.entry.date.localeCompare(b.entry.date))
  const openCharges = charges.filter((row) => !row.entry.paid)
  const paidCharges = charges.filter((row) => row.entry.paid).reverse()
  const reminders = vehicle ? remindersFor(vehicle, history) : []
  const chargeRow = ({ entry, occurrence }: (typeof charges)[number]) => <EntryRow key={entry.key} entry={{ ...entry, title: entry.title.replace(` · ${vehicle.name}`, ''), detail: chargeKinds.find(([id]) => id === occurrence.tx.vehicle_charge)?.[1] ?? 'Despesa' }} busy={busy} onToggle={() => onToggle(occurrence)} />

  const [urgent, ...others] = reminders
  const cleanTitle = (title: string) => title.replace(` · ${vehicle.name}`, '')
  // Cobranças mensais com fim: mostra a série inteira. Sem data final, olha só até o fim do mês que vem.
  const now = new Date()
  const series = transactions.filter((tx) => tx.recurring && tx.vehicle_charge !== 'maintenance').map((tx) => {
    const until = tx.recurrence_end_date ? new Date(`${tx.recurrence_end_date}T12:00:00`) : new Date(now.getFullYear(), now.getMonth() + 2, 0, 12)
    const items = occurrencesBetween([tx], payments, new Date(`${tx.transaction_date}T12:00:00`), until)
    const paid = items.filter((item) => item.status === 'paid').length
    return { tx, items, paid, next: items.find((item) => item.status === 'pending'), rest: sumEntries(items.filter((item) => item.status === 'pending')) }
  }).sort((a, b) => Number(!a.next) - Number(!b.next) || (a.next?.date ?? '').localeCompare(b.next?.date ?? ''))
  const activeSeries = series.filter((row) => row.next).length
  const openCount = openCharges.length + activeSeries
  const openTotal = sumEntries(openCharges.map((row) => row.entry))
  const visibleHistory = showAll ? history : history.slice(0, 4)

  return <div className="m-page vehicles-page">
    <header className="m-heading"><h1>Veículos</h1>{vehicle && <button className="icon-button" aria-label="Adicionar veículo" title="Adicionar veículo" onClick={() => setDialog({ type: 'vehicle', vehicle: null })}><Plus size={22} /></button>}</header>
    {!vehicle ? <EmptyState icon={Motorbike} title="Sua garagem está vazia" text="Cadastre sua moto ou carro para acompanhar manutenções e débitos." action={<button className="button button-primary" onClick={() => setDialog({ type: 'vehicle', vehicle: null })}><Plus size={16} /> Adicionar veículo</button>} /> : <>
      {data.vehicles.length > 1 && <div className="vehicle-tabs" role="group" aria-label="Escolher veículo">{data.vehicles.map((item) => <button key={item.id} aria-pressed={item.id === vehicle.id} onClick={() => { setSelectedId(item.id); setShowPaid(false); setShowAll(false) }}><VehicleIcon kind={item.kind} size={18} />{item.name}</button>)}</div>}
      <div className="month-layout vehicle-layout">
        <section className="vehicle-hero" aria-label={vehicle.name}>
          <span className="vehicle-ghost" aria-hidden><VehicleIcon kind={vehicle.kind} size={230} /></span>
          <header><div><h2>{vehicle.name}</h2>{(vehicle.plate || vehicle.year) && <p>{vehicle.plate && <span className="vehicle-plate">{vehicle.plate}</span>}{vehicle.year}</p>}</div><button className="icon-button" aria-label={`Editar ${vehicle.name}`} onClick={() => setDialog({ type: 'vehicle', vehicle })}><Pencil size={17} /></button></header>
          <button className="vehicle-odometer" aria-label={`${km(vehicle.current_km)}. Atualizar quilometragem`} onClick={() => setDialog({ type: 'km' })}><strong>{kmInput(vehicle.current_km)}</strong><span>km</span><em>Atualizar</em></button>
          {urgent ? <div className={`vehicle-next-up vehicle-${urgent.state}`}><Gauge left={urgent.left} late={urgent.state === 'late'} /><div><small>{urgent.state === 'late' ? 'Precisa fazer agora' : 'Próxima manutenção'}</small><strong>{urgent.item.title}</strong><span>{urgent.text}</span></div></div>
            : <button className="vehicle-next-up vehicle-start" onClick={() => setDialog({ type: 'maintenance', item: null })}><span className="vehicle-start-icon"><Wrench size={20} /></span><div><strong>Registre a última troca de óleo</strong><span>O Finly mostra quanto falta para a próxima</span></div></button>}
        </section>
        <div className="month-main">
          <Segmented label="Mostrar" value={tab} onChange={setTab} options={[['care', 'Manutenção'], ['bills', openCount ? `Débitos (${openCount})` : 'Débitos']]} />
          {tab === 'care' ? <>
            <button className="button button-primary vehicle-cta" onClick={() => setDialog({ type: 'maintenance', item: null })}><Plus size={17} /> Registrar manutenção</button>
            {others.length > 0 && <section className="m-section"><header><h2>Depois</h2></header><div className="m-list">{others.map(({ item, state, text, left }) => <div className={`vehicle-later vehicle-${state}`} key={item.id}><span><strong>{item.title}</strong><small>{text}</small></span><span className="vehicle-bar"><i style={{ width: `${left}%` }} /></span></div>)}</div></section>}
            {history.length > 0 && <section className="m-section"><header><h2>Histórico</h2></header><div className="m-list">{visibleHistory.map((item) => <div className="m-row" key={item.id}><button className="m-row-open" aria-haspopup="dialog" onClick={() => setDetail(item)}><span className="m-row-main"><strong>{item.title}</strong><small>{shortDate(item.service_date)} · {km(item.odometer_km)}</small></span>{costOf(item) > 0 && <strong className="m-row-amount">{currency(costOf(item))}</strong>}</button></div>)}</div>{history.length > 4 && <button className="text-button" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>{showAll ? 'Mostrar menos' : `Ver todas (${history.length})`}</button>}</section>}
          </> : <>
            <button className="button button-primary vehicle-cta" onClick={() => setDialog({ type: 'charge' })}><Plus size={17} /> Adicionar débito</button>
            {series.length > 0 && <section className="m-section"><header><h2>Todo mês</h2></header>{series.map(({ tx, items, paid, next, rest }) => { const open = openSeries === tx.id; return <div className="m-list" key={tx.id}>
              <button className="m-purchase" aria-expanded={open} onClick={() => setOpenSeries(open ? '' : tx.id)}>
                <span className="m-purchase-top"><strong>{cleanTitle(tx.description)}</strong><span className="vehicle-series-value">{currency(Number(tx.amount))}<small>/mês</small><ChevronDown size={18} className={open ? 'chevron-open' : ''} /></span></span>
                {tx.recurrence_end_date && <span className="bar"><span style={{ width: `${items.length ? (paid / items.length) * 100 : 0}%` }} /></span>}
                <span className="m-purchase-foot"><small>{tx.recurrence_end_date ? `${paid} de ${items.length} pagas` : 'Sem data para acabar'}</small>{tx.recurrence_end_date && <small>{next ? `Até ${formatDate(tx.recurrence_end_date)} · falta ${currency(rest)}` : 'Tudo pago'}</small>}</span>
              </button>
              {(open ? items : next ? [next] : []).map((item) => <EntryRow key={item.key} entry={{ ...entryFromOccurrence(item), title: tx.recurrence_end_date ? `Mensalidade ${items.indexOf(item) + 1} de ${items.length}` : 'Próxima mensalidade', detail: '' }} busy={busy} onToggle={() => onToggle(item)} />)}
              {open && <div className="vehicle-series-actions"><button className="button button-outline" onClick={() => onEdit(tx)}><Pencil size={15} /> Editar</button><button className="button button-danger-outline" onClick={() => setRemovingSeries(tx)}><Trash2 size={15} /> Excluir</button></div>}
            </div> })}</section>}
            {openCharges.length > 0 ? <section className="m-section"><header><h2>Em aberto</h2><span>{currency(openTotal)}</span></header><div className="m-list">{openCharges.map(chargeRow)}</div></section> : activeSeries === 0 && <p className="vehicle-empty">Nenhum débito em aberto. IPVA, licenciamento, multas e seguro ficam aqui e em Contas do mês.</p>}
            {paidCharges.length > 0 && <section className="m-section"><button className="text-button" aria-expanded={showPaid} onClick={() => setShowPaid(!showPaid)}>{showPaid ? 'Ocultar pagos' : `Ver pagos (${paidCharges.length})`}</button>{showPaid && <div className="m-list">{paidCharges.map(chargeRow)}</div>}</section>}
          </>}
        </div>
      </div>
    </>}

    {dialog?.type === 'vehicle' && <ModalFrame title={dialog.vehicle ? 'Editar veículo' : 'Novo veículo'} onClose={close}><VehicleForm initial={dialog.vehicle} busy={busy} onCancel={close} onDelete={() => { close(); setConfirm('vehicle') }} onSubmit={(input) => void run(() => saveVehicle(input, userId, dialog.vehicle?.id), dialog.vehicle ? 'Veículo atualizado.' : 'Veículo cadastrado.')} /></ModalFrame>}
    {vehicle && dialog?.type === 'km' && <ModalFrame title="Atualizar quilometragem" onClose={close}><KmForm current={vehicle.current_km} busy={busy} onCancel={close} onSubmit={(value) => void run(() => updateVehicleKm(vehicle.id, value), 'Quilometragem atualizada.')} /></ModalFrame>}
    {vehicle && dialog?.type === 'charge' && <ModalFrame title="Novo débito do veículo" onClose={close}><ChargeForm busy={busy} onCancel={close} onSubmitRecurring={(input) => void run(() => addRecurringCharge(vehicle, input, transport), 'Cobrança mensal criada. Ela aparece em Contas do mês até o fim.')} onSubmit={(input) => void run(() => addCharge(vehicle.id, input, transport), 'Débito adicionado também em Contas do mês.')} /></ModalFrame>}
    {vehicle && dialog?.type === 'maintenance' && <ModalFrame title={dialog.item ? 'Editar manutenção' : 'Registrar manutenção'} onClose={close}><MaintenanceForm vehicle={vehicle} history={history} initial={dialog.item} busy={busy} onCancel={close} onSubmit={(input, expense) => void run(() => dialog.item ? updateMaintenance(dialog.item.id, input) : addMaintenance(vehicle.id, input, expense, transport), dialog.item ? 'Manutenção atualizada.' : 'Manutenção registrada.')} /></ModalFrame>}
    {removingSeries && <ConfirmDialog title="Excluir esta cobrança?" text="Todos os meses e o registro do que já foi pago serão apagados. Para só parar antes, use Editar e mude a data final." confirmLabel="Excluir tudo" onCancel={() => setRemovingSeries(null)} onConfirm={() => { const id = removingSeries.id; setRemovingSeries(null); void act(() => deleteTransaction(id), 'Cobrança mensal excluída.') }} />}
    {detail && <BottomSheet title={detail.title} onClose={() => setDetail(null)}>
      <dl className="m-detail"><div><dt>Data</dt><dd>{formatDate(detail.service_date)}</dd></div><div><dt>Quilometragem</dt><dd>{km(detail.odometer_km)}</dd></div>{costOf(detail) > 0 && <div><dt>Valor</dt><dd>{currency(costOf(detail))}</dd></div>}{detail.next_km != null && <div><dt>Próxima com</dt><dd>{km(detail.next_km)}</dd></div>}{detail.next_date && <div><dt>Próxima até</dt><dd>{formatDate(detail.next_date)}</dd></div>}{detail.notes && <div><dt>Observação</dt><dd>{detail.notes}</dd></div>}</dl>
      <div className="m-detail-actions vehicle-detail-actions"><button className="button button-outline" onClick={() => { setDialog({ type: 'maintenance', item: detail }); setDetail(null) }}><Pencil size={15} /> Editar</button><button className="button button-danger-outline" onClick={() => { setConfirm(detail); setDetail(null) }}><Trash2 size={15} /> Excluir</button></div>
    </BottomSheet>}
    {confirm === 'vehicle' && vehicle && <ConfirmDialog title={`Excluir ${vehicle.name}?`} text={`O veículo e ${history.length === 1 ? '1 manutenção' : `${history.length} manutenções`} serão apagados. As despesas continuam em Contas do mês.`} confirmLabel="Excluir veículo" onCancel={() => setConfirm(null)} onConfirm={() => { setConfirm(null); void act(() => deleteVehicle(vehicle.id), 'Veículo excluído.') }} />}
    {confirm && confirm !== 'vehicle' && <ConfirmDialog title="Excluir manutenção?" text={`"${confirm.title}" sairá do histórico.${confirm.transaction_id ? ' A despesa ligada a ela continua em Contas do mês.' : ''}`} confirmLabel="Excluir" onCancel={() => setConfirm(null)} onConfirm={() => { const id = confirm.id; setConfirm(null); void act(() => deleteMaintenance(id), 'Manutenção excluída.') }} />}
  </div>
}

function FormActions({ busy, label, onCancel }: { busy: boolean; label: string; onCancel: () => void }) {
  return <div className="modal-actions"><button type="button" className="button button-outline" onClick={onCancel}>Cancelar</button><button className="button button-primary" disabled={busy}>{busy ? 'Salvando...' : label}<ArrowRight size={16} /></button></div>
}

function VehicleForm({ initial, busy, onSubmit, onCancel, onDelete }: { initial: Vehicle | null; busy: boolean; onSubmit: (input: VehicleInput) => void; onCancel: () => void; onDelete: () => void }) {
  const [kind, setKind] = useState<VehicleKind>(initial?.kind ?? 'motorcycle')
  const [name, setName] = useState(initial?.name ?? '')
  const [plate, setPlate] = useState(initial?.plate ?? '')
  const [year, setYear] = useState(initial?.year ? String(initial.year) : '')
  const [odometer, setOdometer] = useState(kmInput(initial?.current_km))
  const [error, setError] = useState('')
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!name.trim()) return setError('Informe um nome ou modelo.')
    if (plate && !/^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(plate)) return setError('Placa inválida. Use ABC1234 ou ABC1D23.')
    if (year && (Number(year) < 1900 || Number(year) > new Date().getFullYear() + 1)) return setError('Confira o ano do veículo.')
    if (Number.isNaN(parseKm(odometer))) return setError('Informe a quilometragem atual.')
    onSubmit({ kind, name: name.trim(), plate: plate || null, year: year ? Number(year) : null, current_km: parseKm(odometer) })
  }
  return <form className="form-stack modal-form" onSubmit={submit} noValidate>
    <div className="type-switch vehicle-switch" role="radiogroup" aria-label="Tipo de veículo">{([['motorcycle', 'Moto'], ['car', 'Carro']] as const).map(([id, label]) => <button key={id} type="button" role="radio" aria-checked={kind === id} className={kind === id ? 'type-selected' : ''} onClick={() => setKind(id)}><VehicleIcon kind={id} size={18} /> {label}</button>)}</div>
    <label>Nome ou modelo<input value={name} onChange={(event) => setName(event.target.value)} placeholder={kind === 'motorcycle' ? 'Ex.: Minha moto' : 'Ex.: Meu carro'} maxLength={60} /></label>
    <label>Quilometragem atual<input inputMode="numeric" value={odometer} onChange={(event) => setOdometer(maskKm(event.target.value))} placeholder="Ex.: 12.500" /></label>
    <div className="form-two"><label>Placa (opcional)<input value={plate} onChange={(event) => setPlate(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 7))} placeholder="ABC1D23" autoCapitalize="characters" autoComplete="off" /></label><label>Ano (opcional)<input inputMode="numeric" value={year} onChange={(event) => setYear(event.target.value.replace(/\D/g, '').slice(0, 4))} placeholder="Ex.: 2022" /></label></div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {initial && <button type="button" className="text-button danger-text" onClick={onDelete}>Excluir este veículo</button>}
    <FormActions busy={busy} label="Salvar veículo" onCancel={onCancel} />
  </form>
}

function KmForm({ current, busy, onSubmit, onCancel }: { current: number; busy: boolean; onSubmit: (value: number) => void; onCancel: () => void }) {
  const [value, setValue] = useState(kmInput(current))
  const parsed = parseKm(value)
  return <form className="form-stack modal-form" onSubmit={(event) => { event.preventDefault(); if (!Number.isNaN(parsed)) onSubmit(parsed) }}>
    <label>Quanto marca o painel?<input inputMode="numeric" autoFocus value={value} onChange={(event) => setValue(maskKm(event.target.value))} required /></label>
    {parsed < current && <div className="form-hint">Esse número é menor que o atual ({km(current)}). Confira antes de salvar.</div>}
    <FormActions busy={busy} label="Salvar" onCancel={onCancel} />
  </form>
}

const MAX_TIMES = 120
/** Vencimento número `times` de uma cobrança mensal. */
const dueAfter = (first: string, times: number) => localDate(addMonthsClamped(new Date(`${first}T12:00:00`), times - 1))
function timesUntil(first: string, until: string) {
  let times = 0
  while (times < MAX_TIMES && dueAfter(first, times + 1) <= until) times++
  return times
}

type ChargeMode = 'once' | 'split' | 'monthly'
function ChargeForm({ busy, onSubmit, onSubmitRecurring, onCancel }: { busy: boolean; onSubmit: (input: ChargeInput) => void; onSubmitRecurring: (input: RecurringChargeInput) => void; onCancel: () => void }) {
  const today = localDate(new Date())
  const [charge, setCharge] = useState<VehicleCharge>('ipva')
  const [mode, setMode] = useState<ChargeMode>('once')
  const [description, setDescription] = useState('')
  const [amount, setAmount] = useState('')
  const [count, setCount] = useState('3')
  const [date, setDate] = useState(today)
  const [times, setTimes] = useState('12')
  const [until, setUntil] = useState(() => dueAfter(today, 12))
  const [error, setError] = useState('')
  const label = chargeKinds.find(([id]) => id === charge)![1]
  const value = parseMoney(amount)
  const parts = mode === 'split' ? Math.min(24, Math.max(2, parseInt(count, 10) || 2)) : 1
  const monthly = mode === 'monthly' && date && until ? timesUntil(date, until) : 0
  // "Quantas vezes" e "até quando" são o mesmo dado: mexer em um atualiza o outro.
  function changeTimes(next: string) { setError(''); setTimes(next); const total = parseInt(next, 10); if (date && total >= 1 && total <= MAX_TIMES) setUntil(dueAfter(date, total)) }
  function changeUntil(next: string) { setError(''); setUntil(next); if (date && next) setTimes(String(timesUntil(date, next))) }
  function changeDate(next: string) { setError(''); setDate(next); const total = parseInt(times, 10); if (next && total >= 1 && total <= MAX_TIMES) setUntil(dueAfter(next, total)) }
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!Number.isFinite(value) || value <= 0) return setError('Informe o valor (ex.: 350,00).')
    if (!date) return setError('Informe o vencimento.')
    const rounded = Math.round(value * 100) / 100
    const name = description.trim() || (charge === 'ipva' || charge === 'licensing' ? `${label} ${date.slice(0, 4)}` : label)
    if (mode === 'monthly') {
      if (!until || until < date) return setError('A data final precisa ser igual ou depois do primeiro vencimento.')
      return onSubmitRecurring({ charge, description: name, amount: rounded, firstDue: date, until })
    }
    if (Math.round(value * 100) < parts) return setError('O valor é baixo demais para esse número de parcelas.')
    onSubmit({ charge, description: name, total: rounded, count: parts, firstDue: date })
  }
  return <form className="form-stack modal-form" onSubmit={submit} noValidate>
    <div className="form-two"><label>O que é?<select value={charge} onChange={(event) => { const next = event.target.value as VehicleCharge; setCharge(next); if (next === 'insurance') setMode('monthly') }}>{chargeKinds.map(([id, text]) => <option key={id} value={id}>{text}</option>)}</select></label><label>Descrição (opcional)<input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={90} placeholder={label} /></label></div>
    <div className="type-switch vehicle-switch vehicle-mode" role="radiogroup" aria-label="Como você paga">{([['once', 'À vista'], ['split', 'Parcelado'], ['monthly', 'Todo mês']] as const).map(([id, text]) => <button key={id} type="button" role="radio" aria-checked={mode === id} className={mode === id ? 'type-selected' : ''} onClick={() => { setError(''); setMode(id) }}>{text}</button>)}</div>
    <label>{mode === 'monthly' ? 'Valor por mês' : 'Valor total'}<span className="money-input"><span>R$</span><input inputMode="decimal" value={amount} onChange={(event) => { setError(''); setAmount(event.target.value.replace(/[^\d.,]/g, '')) }} placeholder="0,00" /></span></label>
    {mode === 'split' ? <div className="form-two"><label>Parcelas<input type="number" min="2" max="24" value={count} onChange={(event) => setCount(event.target.value)} onBlur={() => setCount(String(parts))} /></label><label>Primeiro vencimento<input type="date" value={date} onChange={(event) => changeDate(event.target.value)} /></label></div>
      : <label>{mode === 'monthly' ? 'Próximo vencimento' : 'Vencimento'}<input type="date" value={date} onChange={(event) => changeDate(event.target.value)} /></label>}
    {mode === 'monthly' && <div className="form-two"><label>Até quando<input type="date" min={date} value={until} onChange={(event) => changeUntil(event.target.value)} /></label><label>Quantas vezes<input type="number" min="1" max={MAX_TIMES} value={times} onChange={(event) => changeTimes(event.target.value)} onBlur={() => setTimes(String(monthly))} /></label></div>}
    {mode === 'split' && value > 0 && <div className="vehicle-preview"><strong>{parts}x de cerca de {currency(value / parts)}</strong></div>}
    {mode === 'monthly' && monthly > 0 && <div className="vehicle-preview"><strong>{monthly} {monthly === 1 ? 'cobrança' : 'cobranças'}{value > 0 ? ` de ${currency(value)}` : ''}</strong><span>{value > 0 ? `Total ${currency(value * monthly)} · ` : ''}última em {formatDate(dueAfter(date, monthly))}</span></div>}
    {error && <div className="form-error" role="alert">{error}</div>}
    <FormActions busy={busy} label="Adicionar" onCancel={onCancel} />
  </form>
}

function MaintenanceForm({ vehicle, history, initial, busy, onSubmit, onCancel }: { vehicle: Vehicle; history: VehicleMaintenance[]; initial: VehicleMaintenance | null; busy: boolean; onSubmit: (input: MaintenanceInput, expense: ExpenseOption) => void; onCancel: () => void }) {
  // Repete o intervalo que a própria pessoa usou da última vez para o mesmo serviço.
  const suggestNext = (kind: MaintenanceKind, base: number) => { const last = kind === 'other' ? undefined : history.find((item) => item.kind === kind && item.next_km != null); return last && !Number.isNaN(base) ? kmInput(base + last.next_km! - last.odometer_km) : '' }
  const [kind, setKind] = useState<MaintenanceKind>(initial?.kind ?? 'oil')
  const [title, setTitle] = useState(initial?.title ?? '')
  const [date, setDate] = useState(initial?.service_date ?? localDate(new Date()))
  const [odometer, setOdometer] = useState(kmInput(initial?.odometer_km ?? vehicle.current_km))
  const [amount, setAmount] = useState(initial?.cost ? moneyInput(Number(initial.cost)) : '')
  const [nextKm, setNextKm] = useState(initial ? kmInput(initial.next_km) : suggestNext('oil', vehicle.current_km))
  const [nextTouched, setNextTouched] = useState(Boolean(initial))
  const [nextDate, setNextDate] = useState(initial?.next_date ?? '')
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [expense, setExpense] = useState<ExpenseOption>('none')
  const [error, setError] = useState('')
  const label = maintenanceKinds.find(([id]) => id === kind)![1]
  const cost = parseMoney(amount)
  const linked = Boolean(initial?.transaction_id)
  function submit(event: FormEvent) {
    event.preventDefault()
    const at = parseKm(odometer); const next = nextKm ? parseKm(nextKm) : null
    if (kind === 'other' && !title.trim()) return setError('Diga qual foi o serviço.')
    if (!date) return setError('Informe a data do serviço.')
    if (Number.isNaN(at)) return setError('Informe a quilometragem no dia do serviço.')
    if (!Number.isFinite(cost)) return setError('Confira o valor (ex.: 85,00).')
    if (next != null && next <= at) return setError('A próxima troca precisa ser com mais km do que a atual.')
    if (nextDate && nextDate <= date) return setError('A data da próxima precisa ser depois do serviço.')
    onSubmit({ kind, title: title.trim() || label, service_date: date, odometer_km: at, cost: cost > 0 ? cost : null, next_km: next, next_date: nextDate || null, notes: notes.trim() || null }, cost > 0 ? expense : 'none')
  }
  return <form className="form-stack modal-form" onSubmit={submit} noValidate>
    <div className="form-two"><label>Serviço<select value={kind} onChange={(event) => { const next = event.target.value as MaintenanceKind; setKind(next); if (!initial) { setTitle(''); if (!nextTouched) setNextKm(suggestNext(next, parseKm(odometer))) } }}>{maintenanceKinds.map(([id, text]) => <option key={id} value={id}>{text}</option>)}</select></label><label>{kind === 'other' ? 'Qual serviço?' : 'Detalhe (opcional)'}<input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={100} placeholder={label} /></label></div>
    <div className="form-two"><label>Data<input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label><label>Km no dia<input inputMode="numeric" value={odometer} onChange={(event) => { const value = maskKm(event.target.value); setOdometer(value); if (!nextTouched) setNextKm(suggestNext(kind, parseKm(value))) }} /></label></div>
    <fieldset className="vehicle-next"><legend>Quando fazer de novo?</legend><p>Opcional. Use o intervalo do manual do veículo; vale o que chegar primeiro.</p><div className="form-two"><label>Com quantos km<input inputMode="numeric" value={nextKm} onChange={(event) => { setNextTouched(true); setNextKm(maskKm(event.target.value)) }} placeholder="Km no painel" /></label><label>Ou até a data<input type="date" value={nextDate} onChange={(event) => setNextDate(event.target.value)} /></label></div></fieldset>
    {!linked && <label>Valor pago (opcional)<span className="money-input"><span>R$</span><input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value.replace(/[^\d.,]/g, ''))} placeholder="0,00" /></span></label>}
    {linked && <div className="form-hint">O valor está ligado a uma despesa. Para mudar, edite em Contas do mês.</div>}
    {!initial && cost > 0 && <label>Lançar em Contas do mês?<select value={expense} onChange={(event) => setExpense(event.target.value as ExpenseOption)}><option value="none">Não, só guardar no histórico</option><option value="paid">Sim, já paguei (desconta do saldo)</option><option value="pending">Sim, ainda vou pagar</option></select></label>}
    <label>Observação (opcional)<textarea rows={2} maxLength={500} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Óleo usado, oficina, garantia..." /></label>
    {error && <div className="form-error" role="alert">{error}</div>}
    <FormActions busy={busy} label="Salvar" onCancel={onCancel} />
  </form>
}
