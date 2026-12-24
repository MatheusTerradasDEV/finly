import { useState, type FormEvent } from 'react'
import { ArrowRight, Car, Motorbike, Pencil, Plus, Trash2, Wrench } from 'lucide-react'
import { addCharge, addMaintenance, deleteMaintenance, deleteVehicle, saveVehicle, updateMaintenance, updateVehicleKm, type ChargeInput, type ExpenseOption, type MaintenanceInput, type VehicleInput } from '../services/vehicles'
import type { MaintenanceKind, Transaction, Vehicle, VehicleCharge, VehicleKind, VehicleMaintenance, WorkspaceData } from '../types'
import { currency, entryFromOccurrence, formatDate, localDate, sumEntries, todayKey, type Occurrence } from '../utils/finance'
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

export default function VehiclesPage({ data, userId, busy, act, onToggle }: { data: WorkspaceData; userId: string; busy: boolean; act: Act; onToggle: (item: Occurrence) => void }) {
  const [selectedId, setSelectedId] = useState('')
  const [dialog, setDialog] = useState<Dialog>(null)
  const [detail, setDetail] = useState<VehicleMaintenance | null>(null)
  const [confirm, setConfirm] = useState<'vehicle' | VehicleMaintenance | null>(null)
  const [tab, setTab] = useState<'care' | 'bills'>('care')
  const [showAll, setShowAll] = useState(false)
  const [showPaid, setShowPaid] = useState(false)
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
          <Segmented label="Mostrar" value={tab} onChange={setTab} options={[['care', 'Manutenção'], ['bills', openCharges.length ? `Débitos (${openCharges.length})` : 'Débitos']]} />
          {tab === 'care' ? <>
            <button className="button button-primary vehicle-cta" onClick={() => setDialog({ type: 'maintenance', item: null })}><Plus size={17} /> Registrar manutenção</button>
            {others.length > 0 && <section className="m-section"><header><h2>Depois</h2></header><div className="m-list">{others.map(({ item, state, text, left }) => <div className={`vehicle-later vehicle-${state}`} key={item.id}><span><strong>{item.title}</strong><small>{text}</small></span><span className="vehicle-bar"><i style={{ width: `${left}%` }} /></span></div>)}</div></section>}
            {history.length > 0 && <section className="m-section"><header><h2>Histórico</h2></header><div className="m-list">{visibleHistory.map((item) => <div className="m-row" key={item.id}><button className="m-row-open" aria-haspopup="dialog" onClick={() => setDetail(item)}><span className="m-row-main"><strong>{item.title}</strong><small>{shortDate(item.service_date)} · {km(item.odometer_km)}</small></span>{costOf(item) > 0 && <strong className="m-row-amount">{currency(costOf(item))}</strong>}</button></div>)}</div>{history.length > 4 && <button className="text-button" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>{showAll ? 'Mostrar menos' : `Ver todas (${history.length})`}</button>}</section>}
          </> : <>
            <button className="button button-primary vehicle-cta" onClick={() => setDialog({ type: 'charge' })}><Plus size={17} /> Adicionar débito</button>
            {openCharges.length > 0 ? <section className="m-section"><header><h2>Em aberto</h2><span>{currency(openTotal)}</span></header><div className="m-list">{openCharges.map(chargeRow)}</div></section> : <p className="vehicle-empty">Nenhum débito em aberto. IPVA, licenciamento, multas e seguro ficam aqui e em Contas do mês.</p>}
            {paidCharges.length > 0 && <section className="m-section"><button className="text-button" aria-expanded={showPaid} onClick={() => setShowPaid(!showPaid)}>{showPaid ? 'Ocultar pagos' : `Ver pagos (${paidCharges.length})`}</button>{showPaid && <div className="m-list">{paidCharges.map(chargeRow)}</div>}</section>}
          </>}
        </div>
      </div>
    </>}

    {dialog?.type === 'vehicle' && <ModalFrame title={dialog.vehicle ? 'Editar veículo' : 'Novo veículo'} onClose={close}><VehicleForm initial={dialog.vehicle} busy={busy} onCancel={close} onDelete={() => { close(); setConfirm('vehicle') }} onSubmit={(input) => void run(() => saveVehicle(input, userId, dialog.vehicle?.id), dialog.vehicle ? 'Veículo atualizado.' : 'Veículo cadastrado.')} /></ModalFrame>}
    {vehicle && dialog?.type === 'km' && <ModalFrame title="Atualizar quilometragem" onClose={close}><KmForm current={vehicle.current_km} busy={busy} onCancel={close} onSubmit={(value) => void run(() => updateVehicleKm(vehicle.id, value), 'Quilometragem atualizada.')} /></ModalFrame>}
    {vehicle && dialog?.type === 'charge' && <ModalFrame title="Novo débito do veículo" onClose={close}><ChargeForm busy={busy} onCancel={close} onSubmit={(input) => void run(() => addCharge(vehicle.id, input, transport), 'Débito adicionado também em Contas do mês.')} /></ModalFrame>}
    {vehicle && dialog?.type === 'maintenance' && <ModalFrame title={dialog.item ? 'Editar manutenção' : 'Registrar manutenção'} onClose={close}><MaintenanceForm vehicle={vehicle} history={history} initial={dialog.item} busy={busy} onCancel={close} onSubmit={(input, expense) => void run(() => dialog.item ? updateMaintenance(dialog.item.id, input) : addMaintenance(vehicle.id, input, expense, transport), dialog.item ? 'Manutenção atualizada.' : 'Manutenção registrada.')} /></ModalFrame>}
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

function ChargeForm({ busy, onSubmit, onCancel }: { busy: boolean; onSubmit: (input: ChargeInput) => void; onCancel: () => void }) {
  const [charge, setCharge] = useState<VehicleCharge>('ipva')
  const [description, setDescription] = useState('')
  const [amount, setAmount] = useState('')
  const [count, setCount] = useState('1')
  const [date, setDate] = useState(localDate(new Date()))
  const [error, setError] = useState('')
  const label = chargeKinds.find(([id]) => id === charge)![1]
  const value = parseMoney(amount)
  const parts = Math.min(24, Math.max(1, parseInt(count, 10) || 1))
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!Number.isFinite(value) || value <= 0) return setError('Informe o valor total (ex.: 350,00).')
    if (!date) return setError('Informe o vencimento.')
    if (Math.round(value * 100) < parts) return setError('O valor é baixo demais para esse número de parcelas.')
    onSubmit({ charge, description: description.trim() || (charge === 'ipva' || charge === 'licensing' ? `${label} ${date.slice(0, 4)}` : label), total: Math.round(value * 100) / 100, count: parts, firstDue: date })
  }
  return <form className="form-stack modal-form" onSubmit={submit} noValidate>
    <div className="form-two"><label>O que é?<select value={charge} onChange={(event) => setCharge(event.target.value as VehicleCharge)}>{chargeKinds.map(([id, text]) => <option key={id} value={id}>{text}</option>)}</select></label><label>Descrição (opcional)<input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={90} placeholder={label} /></label></div>
    <label>Valor total<span className="money-input"><span>R$</span><input inputMode="decimal" value={amount} onChange={(event) => { setError(''); setAmount(event.target.value.replace(/[^\d.,]/g, '')) }} placeholder="0,00" /></span></label>
    <div className="form-two"><label>Parcelas<input type="number" min="1" max="24" value={count} onChange={(event) => setCount(event.target.value)} onBlur={() => setCount(String(parts))} /></label><label>{parts > 1 ? 'Primeiro vencimento' : 'Vencimento'}<input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label></div>
    {parts > 1 && value > 0 && <div className="form-hint">{parts} parcelas mensais de cerca de {currency(value / parts)}.</div>}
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
