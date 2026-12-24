import { useEffect, useRef, type ReactNode } from 'react'
import { Check, Repeat, Trash2, X, type LucideIcon } from 'lucide-react'
import { currency, type MonthEntry } from '../utils/finance'

/** "18 dez" no ano atual, "18 dez 2027" nos demais. */
export const shortDate = (value: string) => {
  const date = new Date(`${value}T12:00:00`)
  const month = new Intl.DateTimeFormat('pt-BR', { month: 'short' }).format(date).replace('.', '')
  return `${date.getDate()} ${month}${date.getFullYear() === new Date().getFullYear() ? '' : ` ${date.getFullYear()}`}`
}

/** Impede que a página role por trás de uma janela aberta no celular. */
function useScrollLock() {
  useEffect(() => { document.body.classList.add('scroll-locked'); return () => document.body.classList.remove('scroll-locked') }, [])
}

export function BottomSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const card = useRef<HTMLElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useScrollLock()
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    card.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close.current()
      if (event.key !== 'Tab' || !card.current) return
      const buttons = card.current.querySelectorAll<HTMLElement>('button')
      const first = buttons[0]; const last = buttons[buttons.length - 1]
      if (event.shiftKey && (document.activeElement === first || document.activeElement === card.current)) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey); previous?.focus({ preventScroll: true }) }
  }, [])
  return <div className="sheet-backdrop" onClick={(event) => event.target === event.currentTarget && onClose()}><section ref={card} className="sheet-card" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}><header className="sheet-header"><h2>{title}</h2><button className="icon-button" aria-label="Fechar" onClick={onClose}><X size={19} /></button></header>{children}</section></div>
}

export function EntryRow({ entry, busy, onToggle, onOpen }: { entry: MonthEntry; busy: boolean; onToggle: () => void; onOpen?: () => void }) {
  const verb = entry.kind === 'income' ? 'recebido' : 'pago'
  const content = <><span className="m-row-main"><strong>{entry.title}</strong><small className={entry.overdue ? 'm-overdue' : ''}>{entry.overdue ? 'Venceu ' : ''}{shortDate(entry.date)}{entry.detail && ` · ${entry.detail}`}{entry.occurrence?.recurring && <Repeat size={12} aria-label="Recorrente" />}</small></span><strong className={`m-row-amount ${entry.kind === 'income' ? 'amount-income' : ''}`}>{entry.kind === 'income' ? '+ ' : ''}{currency(entry.amount)}</strong></>
  return <div className={`m-row ${entry.paid ? 'm-row-done' : ''}`}><button className={`act-check ${entry.paid ? 'act-checked' : ''}`} disabled={busy} onClick={onToggle} title={entry.paid ? 'Desfazer' : `Marcar como ${verb}`} aria-label={entry.paid ? `Desfazer ${entry.title}` : `Marcar ${entry.title} como ${verb}`}>{entry.paid && <Check size={14} strokeWidth={3} />}</button>{onOpen ? <button className="m-row-open" aria-haspopup="dialog" onClick={onOpen}>{content}</button> : content}</div>
}

export function ModalFrame({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useScrollLock()
  useEffect(() => { const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose(); window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey) }, [onClose])
  return <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><section className="modal-card" role="dialog" aria-modal="true" aria-label={title}><div className="modal-header"><div><span className="eyebrow">FINLY · SEU ESPAÇO</span><h2>{title}</h2></div><button className="icon-button" aria-label="Fechar" onClick={onClose}><X size={19} /></button></div>{children}</section></div>
}

/** Aceita "1.234,56", "1234,56", "1234.56" e "R$ 12,90". Retorna NaN quando o texto não é um valor. */
export function parseMoney(value: string) {
  const clean = value.replace(/\s|R\$/g, '')
  if (!clean) return 0
  const normalized = clean.includes(',') || /^\d{1,3}(\.\d{3})+$/.test(clean) ? clean.replace(/\./g, '').replace(',', '.') : clean
  return /^\d*\.?\d{0,2}$/.test(normalized) ? Number(normalized) || 0 : Number.NaN
}
export const moneyInput = (value: number) => value ? value.toFixed(2).replace('.', ',') : ''

export function ConfirmDialog({ title, text, confirmLabel = 'Excluir', tone = 'danger', onCancel, onConfirm }: { tone?: 'danger' | 'pay'; title: string; text: string; confirmLabel?: string; onCancel: () => void; onConfirm: () => void }) {
  useScrollLock()
  useEffect(() => { const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); onCancel() } }; window.addEventListener('keydown', onKey, true); return () => window.removeEventListener('keydown', onKey, true) }, [onCancel])
  return <div className="confirm-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onCancel()}><div className="confirm-card" role="alertdialog" aria-modal="true" aria-label={title}><span className={`confirm-icon ${tone === 'pay' ? 'confirm-pay' : ''}`}>{tone === 'pay' ? <Check size={21} /> : <Trash2 size={19} />}</span><h3>{title}</h3><p>{text}</p><div className="modal-actions confirm-actions"><button className="button button-outline" onClick={onCancel} autoFocus>Cancelar</button><button className={`button ${tone === 'pay' ? 'button-primary' : 'button-danger'}`} onClick={onConfirm}>{confirmLabel}</button></div></div></div>
}

export function EmptyState({ icon: Icon, title, text, action }: { icon: LucideIcon; title: string; text: string; action?: ReactNode }) { return <div className="empty-state"><div className="empty-state-icon"><Icon size={22} /></div><h3>{title}</h3><p>{text}</p>{action}</div> }

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (value: T) => void; label: string }) {
  return <div className="segmented" role="tablist" aria-label={label}>{options.map(([id, text]) => <button key={id} role="tab" aria-selected={value === id} className={value === id ? 'segmented-active' : ''} onClick={() => onChange(id)}>{text}</button>)}</div>
}
