import { Suspense, lazy, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  ArrowDownLeft, ArrowLeft, ArrowRight, ArrowUpRight, CalendarDays,
  Check, CheckCircle2, ChevronDown, CircleHelp, CreditCard, History, LayoutDashboard,
  House, LogOut, MoreHorizontal, Pencil, Plus, Receipt, Repeat, RotateCcw, Search, Settings2, ShieldCheck, ShoppingBag, Sparkles,
  Trash2, TrendingDown, TrendingUp, Wallet, X, type LucideIcon,
} from 'lucide-react'
import { isSupabaseConfigured, supabase } from './lib/supabase'
import { useFinance } from './hooks/useFinance'
import { createPurchase, createTransaction, deleteCategory, deletePurchase, deletePurchases, deleteTransaction, endRecurrence, markInstallmentsPaid, payOccurrence, saveCategory, unpayOccurrence, setInstallmentStatus, setTransactionStatus, updateBalance, updatePurchase, updateTransaction, type PurchaseInput } from './services/finance'
import type { Category, Installment, Purchase, Recurrence, Transaction, TransactionKind, WorkspaceData } from './types'
import { calculateProjection, currency, entryFromInstallment, entryFromOccurrence, formatDate, indexPayments, localDate, monthKey, monthLabel, monthOccurrences, monthSummary, occurrencesBetween, recurrenceLabel, sumEntries, todayKey, type MonthEntry, type Occurrence, type PaymentIndex } from './utils/finance'
import './styles.css'

type Page = 'dashboard' | 'purchases' | 'month' | 'history' | 'forecast' | 'assistant'
type Modal = 'purchase' | 'transaction' | 'balance' | 'categories' | 'simulator' | null
type Notice = { kind: 'success' | 'error'; text: string } | null
const ProjectionChart = lazy(() => import('./components/ProjectionChart'))
const CategoryChart = lazy(() => import('./components/CategoryChart'))

const navigation: { id: Page; label: string; icon: LucideIcon }[] = [
  { id: 'dashboard', label: 'Visão geral', icon: LayoutDashboard },
  { id: 'month', label: 'Contas do mês', icon: Receipt },
  { id: 'purchases', label: 'Compras', icon: ShoppingBag },
  { id: 'history', label: 'Histórico de compras', icon: History },
  { id: 'forecast', label: 'Previsão financeira', icon: TrendingUp },
  { id: 'assistant', label: 'Assistente', icon: Sparkles },
]
const navigationGroups = [
  { label: 'INÍCIO', items: navigation.slice(0, 1) },
  { label: 'FINANÇAS', items: navigation.slice(1, 4) },
  { label: 'PLANEJAMENTO', items: navigation.slice(4) },
]

/** Destinos fixos da barra inferior no celular; os demais ficam na folha "Mais". */
const bottomNavigation: { id: Page; label: string; icon: LucideIcon }[] = [
  { id: 'dashboard', label: 'Início', icon: House },
  { id: 'month', label: 'Contas', icon: Receipt },
  { id: 'purchases', label: 'Compras', icon: ShoppingBag },
]
const moreNavigation = navigation.filter((item) => !bottomNavigation.some((fixed) => fixed.id === item.id))

/** Uma compra está finalizada quando todas as suas parcelas foram pagas. */
function splitPurchases(data: WorkspaceData) {
  const schedule = new Map<string, Installment[]>()
  data.installments.forEach((item) => schedule.set(item.purchase_id, [...(schedule.get(item.purchase_id) ?? []), item]))
  const finishedIds = new Set(data.purchases.filter((purchase) => { const parts = schedule.get(purchase.id) ?? []; return parts.length > 0 && parts.every((part) => part.status === 'paid') }).map((purchase) => purchase.id))
  const active: WorkspaceData = { ...data, purchases: data.purchases.filter((purchase) => !finishedIds.has(purchase.id)), installments: data.installments.filter((item) => !finishedIds.has(item.purchase_id)) }
  return { schedule, finishedIds, active }
}

const errorTranslations: [RegExp, string][] = [
  [/reopen paid installments/i, 'Esta compra já tem parcelas pagas. Reabra-as antes de alterar valores ou parcelas.'],
  [/at least one cent|invalid purchase amount/i, 'Valor ou quantidade de parcelas inválidos. Cada parcela precisa ter pelo menos R$ 0,01.'],
  [/category not found/i, 'Categoria não encontrada. Atualize a página e tente novamente.'],
  [/purchase not found/i, 'Compra não encontrada. Ela pode ter sido excluída.'],
  [/invalid purchase items/i, 'A lista de produtos é inválida.'],
  [/authentication required|jwt/i, 'Sua sessão expirou. Entre novamente.'],
  [/failed to fetch|network/i, 'Sem conexão com o servidor. Verifique sua internet.'],
]
function friendlyError(error: unknown) {
  const message = error instanceof Error ? error.message : typeof error === 'object' && error && 'message' in error ? String((error as { message: unknown }).message) : ''
  return errorTranslations.find(([pattern]) => pattern.test(message))?.[1] ?? (message || 'Não foi possível concluir a ação.')
}

export default function App() {
  const [session, setSession] = useState<Awaited<ReturnType<NonNullable<typeof supabase>['auth']['getSession']>>['data']['session']>(null)
  const [authReady, setAuthReady] = useState(false)
  const [passwordRecovery, setPasswordRecovery] = useState(false)
  const [page, setPage] = useState<Page>('dashboard')
  const [selectedMonth, setSelectedMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1, 12))
  const [modal, setModal] = useState<Modal>(null)
  const [transactionKind, setTransactionKind] = useState<TransactionKind>('expense')
  const [editingPurchase, setEditingPurchase] = useState<Purchase | null>(null)
  const [editingTransaction, setEditingTransaction] = useState<Transaction | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const [sheet, setSheet] = useState<'add' | 'more' | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!supabase) { setAuthReady(true); return }
    void supabase.auth.getSession().then(({ data }) => { setSession(data.session); setAuthReady(true) })
    const { data: listener } = supabase.auth.onAuthStateChange((event, next) => { setSession(next); if (event === 'PASSWORD_RECOVERY') setPasswordRecovery(true) })
    return () => listener.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    const onNavigate = (event: Event) => {
      const next = (event as CustomEvent<Page>).detail
      if (navigation.some((item) => item.id === next)) setPage(next)
    }
    window.addEventListener('finly:navigate', onNavigate)
    return () => window.removeEventListener('finly:navigate', onNavigate)
  }, [])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 3600)
    return () => window.clearTimeout(timer)
  }, [notice])

  // Cada página começa do topo, em vez de herdar a rolagem da anterior.
  useEffect(() => { window.scrollTo(0, 0) }, [page])

  const user = session?.user
  const finance = useFinance(user?.id ?? '')
  const data = finance.data
  const email = user?.email ?? ''
  const split = useMemo(() => data ? splitPurchases(data) : null, [data])
  const payments = useMemo(() => indexPayments(data?.payments ?? [], data?.paymentsAvailable ?? false), [data])

  async function logout() { await supabase?.auth.signOut() }

  async function withAction(action: () => Promise<unknown>, message: string | ((result: unknown) => string)) {
    setBusy(true)
    try { const result = await action(); await finance.reload(); closeModal(); setNotice({ kind: 'success', text: typeof message === 'function' ? message(result) : message }) }
    catch (error) { setNotice({ kind: 'error', text: friendlyError(error) }) }
    finally { setBusy(false) }
  }

  // Sempre limpa o item em edição ao abrir um formulário novo — evita "Nova compra" abrir a compra editada antes.
  function openModal(next: Modal) {
    if (next === 'purchase') setEditingPurchase(null)
    if (next === 'transaction') setEditingTransaction(null)
    setModal(next)
  }
  function closeModal() { setModal(null); setEditingPurchase(null); setEditingTransaction(null) }
  function toggleOccurrence(item: Occurrence) {
    const paid = item.status === 'paid'
    const action = async () => {
      if (!item.recurring) return setTransactionStatus(item.tx)
      if (item.payment) return unpayOccurrence(item.payment.id)
      if (!data?.paymentsAvailable) {
        if (item.isFirst) return setTransactionStatus(item.tx)
        throw new Error('Aplique a migration 20261118010000_recurring_payments.sql no Supabase para marcar cada mês separadamente.')
      }
      return payOccurrence(item.tx, item.date, user!.id)
    }
    void withAction(action, paid ? (item.type === 'income' ? 'Recebimento desfeito.' : 'Pagamento desfeito.') : item.type === 'income' ? 'Marcado como recebido.' : 'Marcado como pago.')
  }
  function openTransaction(kind: TransactionKind) { setEditingTransaction(null); setTransactionKind(kind); setModal('transaction') }
  function toggleInstallment(item: Installment) { void withAction(() => setInstallmentStatus(item), (finished) => item.status === 'paid' ? 'Parcela reaberta.' : `Parcela paga.${finished ? finishedMessage([finished as string]) : ''}`) }
  const finishedMessage = (names: string[]) => names.length ? ` ${names.length === 1 ? 'Compra finalizada' : 'Compras finalizadas'} e ${names.length === 1 ? 'movida' : 'movidas'} para o histórico: ${names.join(', ')}.` : ''

  if (!isSupabaseConfigured) return <SetupScreen />
  if (!authReady) return <div className="boot-screen"><div className="brand-mark">f</div><span>Preparando seu espaço...</span></div>
  if (session && passwordRecovery) return <PasswordResetScreen onDone={() => setPasswordRecovery(false)} />
  if (!session) return <AuthScreen />

  const displayName = data?.profile.display_name || email.split('@')[0]
  const pendingCount = data ? monthSummary(data.transactions, data.installments, new Date(), payments).bills.openCount : 0
  function goTo(next: Page) { setPage(next); setSheet(null) }
  function fromSheet(action: () => void) { setSheet(null); action() }
  const pageTitle = navigation.find((item) => item.id === page)?.label ?? 'Visão geral'
  return (
    <div className="app-frame">
      <aside className="sidebar">
        <div className="brand"><div className="brand-mark">f</div><span>finly</span><span className="brand-dot">.</span></div>
        <nav className="side-nav" aria-label="Navegação principal">
          {navigationGroups.map((group) => <div className="nav-group" key={group.label}><span className="nav-group-label">{group.label}</span>{group.items.map(({ id, label, icon: Icon }) => <button key={id} className={`nav-item ${page === id ? 'nav-active' : ''}`} onClick={() => setPage(id)}><Icon size={18} strokeWidth={1.8} /><span>{label}</span>{id === 'month' && pendingCount ? <span className="nav-count">{pendingCount}</span> : null}{id === 'history' && split?.finishedIds.size ? <span className="nav-count nav-count-muted">{split.finishedIds.size}</span> : null}</button>)}</div>)}
        </nav>
        <div className="sidebar-bottom">
          <button className="nav-item sidebar-settings" onClick={() => setModal('categories')}><Settings2 size={18} /><span>Categorias</span></button>
          <div className="user-row"><div className="avatar">{displayName.slice(0, 1).toUpperCase()}</div><div className="user-meta"><strong>{displayName}</strong></div><button className="icon-button logout-button" aria-label="Sair da conta" title="Sair" onClick={logout}><LogOut size={16} /></button></div>
        </div>
      </aside>
      <main className="main-area">
        <header className="topbar">
          <div className="topbar-left"><button className="brand mobile-brand" aria-label="Finly: ir para o início" onClick={() => goTo('dashboard')}><span className="brand-mark">f</span><span>finly</span><span className="brand-dot">.</span></button><div className="breadcrumbs"><span>Finanças</span><span className="crumb-slash">/</span><strong>{pageTitle}</strong></div></div>
          <div className="topbar-actions"><button className="button button-outline topbar-cta" onClick={() => openTransaction('expense')}><Plus size={15} /> Lançamento</button><button className="button button-primary topbar-cta" onClick={() => openModal('purchase')}><ShoppingBag size={15} /> Nova compra</button><button className="avatar mobile-avatar" aria-label="Abrir conta e menu" onClick={() => setSheet('more')}>{displayName.slice(0, 1).toUpperCase()}</button></div>
        </header>
        <div className="page-wrap">
          {finance.error && <div className="error-banner"><CircleHelp size={17} /><span>{finance.error} <a href="/SUPABASE_SETUP.md" target="_blank">Ver como configurar</a></span><button className="icon-button" onClick={() => void finance.reload()}><ArrowRight size={16} /></button></div>}
          {finance.loading && !data ? <LoadingState /> : data && split ? <>
            {page === 'dashboard' && <Dashboard data={data} payments={payments} month={selectedMonth} setMonth={setSelectedMonth} openModal={openModal} openPage={setPage} />}
            {page === 'purchases' && <PurchasesPage data={split.active} finishedCount={split.finishedIds.size} openHistory={() => setPage('history')} openCreate={() => openModal('purchase')} onEdit={(purchase) => { setEditingPurchase(purchase); setModal('purchase') }} busy={busy} onToggle={toggleInstallment} onDelete={(id) => void withAction(() => deletePurchase(id), 'Compra excluída e parcelas removidas.')} />}
            {page === 'history' && <HistoryPage data={data} schedule={split.schedule} finishedIds={split.finishedIds} busy={busy} onReopen={(item) => void withAction(() => setInstallmentStatus(item), 'Parcela reaberta. A compra voltou para a lista de compras ativas.')} onDelete={(ids) => void withAction(() => deletePurchases(ids), ids.length === 1 ? 'Compra excluída definitivamente do histórico.' : `${ids.length} compras excluídas definitivamente do histórico.`)} />}
            {page === 'month' && <MonthPage data={data} payments={payments} month={selectedMonth} setMonth={setSelectedMonth} busy={busy} openPurchases={() => setPage('purchases')} onToggleInstallment={toggleInstallment} onToggleOccurrence={toggleOccurrence} onMarkSelected={(ids) => void withAction(() => markInstallmentsPaid(ids), (finished) => `${ids.length} ${ids.length === 1 ? 'parcela marcada como paga' : 'parcelas marcadas como pagas'}.${finishedMessage(finished as string[])}`)} onEdit={(tx) => { setEditingTransaction(tx); setTransactionKind(tx.type); setModal('transaction') }} onDelete={(tx) => void withAction(() => deleteTransaction(tx.id), tx.recurring ? 'Série recorrente excluída.' : 'Lançamento excluído.')} onEndSeries={(tx, date) => void withAction(() => endRecurrence(tx, date), `"${tx.description}" não será mais cobrado a partir de ${monthLabel(new Date(`${date}T12:00:00`))}.`)} />}
            {page === 'forecast' && <ForecastPage data={data} payments={payments} />}
            {page === 'assistant' && <AssistantPage />}
          </> : finance.error ? <EmptyState icon={CircleHelp} title="Não conseguimos carregar seu espaço" text="Confirme se a migration do banco foi aplicada e tente novamente." action={<button className="button button-primary" onClick={() => void finance.reload()}>Tentar novamente <ArrowRight size={15} /></button>} /> : <LoadingState />}
        </div>
      </main>
      <nav className="bottom-bar" aria-label="Navegação principal">
        {bottomNavigation.slice(0, 2).map((item) => <BottomTab key={item.id} {...item} active={page === item.id} onClick={() => goTo(item.id)} />)}
        <button className="bottom-add" aria-label="Adicionar" aria-haspopup="dialog" aria-expanded={sheet === 'add'} onClick={() => setSheet('add')}><Plus size={25} strokeWidth={2.4} /></button>
        {bottomNavigation.slice(2).map((item) => <BottomTab key={item.id} {...item} active={page === item.id} onClick={() => goTo(item.id)} />)}
        <BottomTab label="Mais" icon={MoreHorizontal} active={moreNavigation.some((item) => item.id === page)} opensSheet onClick={() => setSheet('more')} />
      </nav>
      {sheet === 'add' && <BottomSheet title="O que você quer registrar?" onClose={() => setSheet(null)}><div className="sheet-list">
        <SheetAction icon={ArrowUpRight} tone="red" title="Despesa" text="Conta, gasto avulso ou recorrente" onClick={() => fromSheet(() => openTransaction('expense'))} />
        <SheetAction icon={ArrowDownLeft} tone="green" title="Receita" text="Salário, vendas e outras entradas" onClick={() => fromSheet(() => openTransaction('income'))} />
        <SheetAction icon={ShoppingBag} tone="violet" title="Nova compra" text="À vista ou parcelada" onClick={() => fromSheet(() => openModal('purchase'))} />
        <SheetAction icon={Sparkles} tone="blue" title="Simular compra" text="Veja o impacto antes de decidir" onClick={() => fromSheet(() => openModal('simulator'))} />
      </div></BottomSheet>}
      {sheet === 'more' && <BottomSheet title="Mais opções" onClose={() => setSheet(null)}>
        <div className="sheet-grid">
          {moreNavigation.map(({ id, label, icon: Icon }) => <button key={id} className={`sheet-tile ${page === id ? 'sheet-tile-active' : ''}`} aria-current={page === id ? 'page' : undefined} onClick={() => goTo(id)}><Icon size={20} strokeWidth={1.9} /><span>{label}</span></button>)}
          <button className="sheet-tile" onClick={() => fromSheet(() => openModal('categories'))}><Settings2 size={20} strokeWidth={1.9} /><span>Categorias</span></button>
        </div>
        <div className="sheet-account"><div className="avatar">{displayName.slice(0, 1).toUpperCase()}</div><div><strong>{displayName}</strong><small>{email}</small></div><button className="button button-outline" onClick={() => void logout()}><LogOut size={15} /> Sair</button></div>
      </BottomSheet>}
      {modal && data && <ModalFrame title={modal === 'purchase' ? editingPurchase ? 'Editar compra' : 'Nova compra' : modal === 'transaction' ? editingTransaction ? 'Editar lançamento' : 'Novo lançamento' : modal === 'balance' ? 'Atualizar saldo' : modal === 'simulator' ? 'Simular compra' : 'Categorias'} onClose={closeModal}>
        {modal === 'purchase' && <PurchaseForm key={editingPurchase?.id ?? 'new'} initial={editingPurchase} categories={data.categories} busy={busy} onCancel={closeModal} onSubmit={(input) => void withAction(() => editingPurchase ? updatePurchase(editingPurchase.id, input) : createPurchase(input), editingPurchase ? 'Compra e parcelas atualizadas.' : 'Compra criada e parcelas organizadas por mês.')} />}
        {modal === 'transaction' && <TransactionForm key={editingTransaction?.id ?? transactionKind} userId={user!.id} kind={transactionKind} initial={editingTransaction} categories={data.categories} busy={busy} onCancel={closeModal} onSubmit={(input) => void withAction(() => editingTransaction ? updateTransaction(editingTransaction.id, input) : createTransaction(input, user!.id), editingTransaction ? 'Lançamento atualizado.' : input.type === 'income' ? 'Receita adicionada.' : 'Despesa adicionada.')} />}
        {modal === 'balance' && <BalanceForm current={Number(data.profile.current_balance)} busy={busy} onSubmit={(balance) => void withAction(() => updateBalance(user!.id, balance), 'Saldo atualizado.')} />}
        {modal === 'categories' && <CategoriesForm userId={user!.id} categories={data.categories} busy={busy} setBusy={setBusy} reload={finance.reload} notify={setNotice} />}
        {modal === 'simulator' && <SimulatorForm data={data} payments={payments} />}
      </ModalFrame>}
      {notice && <div className={`toast toast-${notice.kind}`} role="status"><span className="toast-icon">{notice.kind === 'success' ? <Check size={17} /> : <X size={17} />}</span>{notice.text}<button onClick={() => setNotice(null)} aria-label="Fechar aviso"><X size={15} /></button></div>}
    </div>
  )
}

/** "18 dez" no ano atual, "18 dez 2027" nos demais. */
const shortDate = (value: string) => {
  const date = new Date(`${value}T12:00:00`)
  const month = new Intl.DateTimeFormat('pt-BR', { month: 'short' }).format(date).replace('.', '')
  return `${date.getDate()} ${month}${date.getFullYear() === new Date().getFullYear() ? '' : ` ${date.getFullYear()}`}`
}

function BottomTab({ label, icon: Icon, active, opensSheet = false, onClick }: { label: string; icon: LucideIcon; active: boolean; opensSheet?: boolean; onClick: () => void }) {
  return <button className={`bottom-tab ${active ? 'bottom-tab-active' : ''}`} aria-current={active && !opensSheet ? 'page' : undefined} aria-haspopup={opensSheet ? 'dialog' : undefined} onClick={onClick}><span className="bottom-tab-icon"><Icon size={21} strokeWidth={active ? 2.3 : 1.9} /></span><span>{label}</span></button>
}

function SheetAction({ icon: Icon, tone, title, text, onClick }: { icon: LucideIcon; tone: 'red' | 'green' | 'violet' | 'blue'; title: string; text: string; onClick: () => void }) {
  return <button className="sheet-action" onClick={onClick}><span className={`stat-icon tone-${tone}`}><Icon size={19} /></span><span><strong>{title}</strong><small>{text}</small></span><ArrowRight size={16} /></button>
}

/** Impede que a página role por trás de uma janela aberta no celular. */
function useScrollLock() {
  useEffect(() => { document.body.classList.add('scroll-locked'); return () => document.body.classList.remove('scroll-locked') }, [])
}

function BottomSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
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

function SetupScreen() {
  return <div className="setup-screen"><div className="setup-card"><div className="brand-mark">f</div><h1>Vamos conectar seu espaço</h1><p>Adicione a URL do projeto e a chave pública do Supabase no arquivo <code>.env.local</code> para entrar no Finly.</p><div className="setup-code">VITE_SUPABASE_URL=https://seu-projeto.supabase.co<br />VITE_SUPABASE_PUBLISHABLE_KEY=sua-chave-publica</div><a href="/SUPABASE_SETUP.md">Abrir instruções de configuração <ArrowRight size={15} /></a></div></div>
}

function AuthScreen() {
  const [mode, setMode] = useState<'login' | 'recovery'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setMessage(''); setError('')
    try {
      if (!supabase) throw new Error('Supabase não configurado.')
      if (mode === 'recovery') {
        const { error: problem } = await supabase.auth.resetPasswordForEmail(email)
        if (problem) throw problem
        setMessage('Enviamos um link de recuperação para seu e-mail.')
      } else {
        const { error: problem } = await supabase.auth.signInWithPassword({ email, password })
        if (problem) throw problem
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Não foi possível entrar. Tente novamente.') }
    finally { setBusy(false) }
  }
  const heading = mode === 'recovery' ? 'Recupere sua senha' : 'Bom ter você de volta'
  return <div className="auth-screen"><div className="auth-art"><div className="brand brand-light"><div className="brand-mark">f</div><span>finly</span><span className="brand-dot">.</span></div><div className="art-orb orb-one" /><div className="art-orb orb-two" /><div className="art-copy"><span className="eyebrow">SEU DINHEIRO, NO SEU RITMO</span><h2>Clareza para<br />escolher melhor.</h2><p>Acompanhe cada mês com mais tranquilidade e menos contas de cabeça.</p><div className="art-balance"><div><small>Saldo projetado</small><strong>R$ 4.820,00</strong></div><div className="art-trend"><TrendingUp size={17} /> +12%</div></div><div className="art-dots"><i /><i /><i /></div></div><div className="auth-art-footer">Organização que cabe na vida real.</div></div><div className="auth-panel"><div className="auth-form-wrap"><div className="auth-mobile-brand"><div className="brand-mark">f</div><b>finly</b></div><div className="auth-eyebrow">{mode === 'login' ? 'ACESSO SEGURO' : 'RECUPERAÇÃO'}</div><h1>{heading}</h1><p className="auth-subtitle">{mode === 'recovery' ? 'Vamos enviar um link para redefinir sua senha.' : 'Entre para ver seu dinheiro com mais clareza.'}</p><form onSubmit={(event) => void submit(event)} className="form-stack"><label>E-mail<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="voce@email.com" required autoComplete="email" /></label>{mode !== 'recovery' && <label>Senha<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Sua senha" minLength={6} required autoComplete="current-password" /></label>}{mode === 'login' && <button type="button" className="forgot-link" onClick={() => { setMode('recovery'); setError(''); setMessage('') }}>Esqueci minha senha</button>}{error && <div className="form-error">{error}</div>}{message && <div className="form-success">{message}</div>}<button className="button button-primary auth-submit" disabled={busy}>{busy ? 'Aguarde...' : mode === 'recovery' ? 'Enviar link de recuperação' : 'Entrar na minha conta'}<ArrowRight size={17} /></button></form>{mode === 'recovery' && <div className="auth-switch"><button onClick={() => { setMode('login'); setError(''); setMessage('') }}>Voltar para entrar</button></div>}<div className="auth-foot"><ShieldCheck size={15} /> Acesso permitido apenas a contas criadas pelo administrador.</div></div></div></div>
}

function PasswordResetScreen({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  async function submit(event: FormEvent) {
    event.preventDefault(); setError(''); setMessage('')
    if (password !== confirmation) { setError('As senhas não coincidem.'); return }
    setBusy(true)
    try {
      const { error: problem } = await supabase!.auth.updateUser({ password })
      if (problem) throw problem
      setMessage('Senha atualizada com sucesso. Você já pode continuar.')
      window.setTimeout(onDone, 900)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Não foi possível alterar a senha.') }
    finally { setBusy(false) }
  }
  return <div className="auth-screen"><div className="auth-art"><div className="brand brand-light"><div className="brand-mark">f</div><span>finly</span><span className="brand-dot">.</span></div><div className="art-copy"><span className="eyebrow">QUASE LÁ</span><h2>Uma nova senha,<br />um novo começo.</h2><p>Escolha uma senha segura para voltar ao seu espaço.</p></div></div><div className="auth-panel"><div className="auth-form-wrap"><div className="auth-eyebrow">SEGURANÇA DA CONTA</div><h1>Atualize sua senha</h1><p className="auth-subtitle">Use pelo menos 6 caracteres.</p><form className="form-stack" onSubmit={(event) => void submit(event)}><label>Nova senha<input type="password" minLength={6} value={password} onChange={(event) => setPassword(event.target.value)} required autoComplete="new-password" /></label><label>Confirme a nova senha<input type="password" minLength={6} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} required autoComplete="new-password" /></label>{error && <div className="form-error">{error}</div>}{message && <div className="form-success">{message}</div>}<button className="button button-primary auth-submit" disabled={busy}>{busy ? 'Salvando...' : 'Salvar nova senha'}<ArrowRight size={16} /></button></form></div></div></div>
}

function Dashboard({ data, payments, month, setMonth, openModal, openPage }: { data: WorkspaceData; payments: PaymentIndex; month: Date; setMonth: (date: Date) => void; openModal: (modal: Modal) => void; openPage: (page: Page) => void }) {
  const summary = monthSummary(data.transactions, data.installments, month, payments)
  const projection = calculateProjection(Number(data.profile.current_balance), data.transactions, data.installments, 6, new Date(), payments)
  const selectedKey = monthKey(month)
  const expensesByCategory = useMemo(() => {
    const rows = monthOccurrences(data.transactions, payments, month).filter((item) => item.type === 'expense').map((item) => ({ name: item.tx.category?.name ?? 'Sem categoria', value: item.amount, color: item.tx.category?.color ?? '#a1a6ad' }))
    data.installments.filter((item) => monthKey(item.due_date) === selectedKey).forEach((item) => rows.push({ name: item.purchase?.category?.name ?? 'Parcelas', value: Number(item.amount), color: item.purchase?.category?.color ?? '#5b6cf0' }))
    const map = new Map<string, { name: string; value: number; color: string }>()
    for (const row of rows) { const old = map.get(row.name); map.set(row.name, { ...row, value: row.value + (old?.value ?? 0) }) }
    return [...map.values()].sort((a, b) => b.value - a.value).slice(0, 5)
  }, [data.transactions, data.installments, payments, month, selectedKey])
  // Próximos compromissos: parcelas pendentes, avulsos pendentes (inclusive atrasados) e recorrentes deste mês e do próximo ainda não pagos.
  const now = new Date()
  const nextWindow = occurrencesBetween(data.transactions, payments, new Date(now.getFullYear(), now.getMonth(), 1, 12), new Date(now.getFullYear(), now.getMonth() + 2, 0, 12))
  const upcoming = [
    ...data.installments.filter((item) => item.status === 'pending').map((item) => ({ title: item.purchase?.name ?? 'Compra', date: item.due_date, amount: Number(item.amount), kind: 'Parcela', overdue: item.due_date < todayKey() })),
    ...data.transactions.filter((tx) => !tx.recurring && tx.status === 'pending').map((tx) => ({ title: tx.description, date: tx.transaction_date, amount: Number(tx.amount), kind: tx.type === 'income' ? 'Receita' : 'Despesa', overdue: tx.transaction_date < todayKey() })),
    ...nextWindow.filter((item) => item.recurring && item.status === 'pending').map((item) => ({ title: item.tx.description, date: item.date, amount: item.amount, kind: item.type === 'income' ? 'Receita' : 'Despesa', overdue: false })),
  ].sort((a, b) => a.date.localeCompare(b.date)).slice(0, 5)
  const name = data.profile.display_name?.split(' ')[0] || 'bem-vindo'
  const balance = Number(data.profile.current_balance)
  const last = projection[projection.length - 1]
  const delta = (last?.balance ?? balance) - balance
  const monthNet = summary.income.total - summary.bills.total
  const today = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date())
  return <>
    <section className="page-heading dashboard-heading">
      <div><span className="eyebrow">{today}</span><h1>Olá, {name}</h1><p>Seu resumo financeiro de {monthLabel(month)}.</p></div>
      <div className="heading-actions"><MonthSelector month={month} setMonth={setMonth} /><button className="button button-outline desktop-only" onClick={() => openModal('simulator')}><Sparkles size={15} /> Simular compra</button></div>
    </section>
    <section className="overview-grid">
      <article className="balance-hero">
        <div className="balance-hero-top"><span className="balance-label"><Wallet size={16} /> Saldo atual</span><button className="hero-chip" onClick={() => openModal('balance')}>Atualizar saldo</button></div>
        <strong className="balance-value">{currency(balance)}</strong>
        <div className="balance-hero-foot">
          <div><small>Projeção para {monthLabel(last?.date ?? month)}</small><b>{currency(last?.balance ?? balance)}</b></div>
          <span className={`hero-delta ${delta >= 0 ? 'hero-up' : 'hero-down'}`}>{delta >= 0 ? <TrendingUp size={14} /> : <TrendingDown size={14} />}{delta >= 0 ? '+' : '−'} {currency(Math.abs(delta))}</span>
        </div>
      </article>
      <div className="stat-grid">
        <StatTile label="Receitas do mês" value={currency(summary.income.total)} icon={ArrowDownLeft} tone="green" />
        <StatTile label="Despesas do mês" value={currency(summary.bills.total)} icon={ArrowUpRight} tone="red" />
        <StatTile label="Resultado do mês" value={`${monthNet < 0 ? '−' : ''}${currency(Math.abs(monthNet))}`} icon={monthNet >= 0 ? TrendingUp : TrendingDown} tone={monthNet >= 0 ? 'green' : 'red'} />
        <StatTile label="Falta pagar no mês" value={currency(summary.bills.open)} icon={Receipt} tone="blue" badge={`${summary.bills.openCount} ${summary.bills.openCount === 1 ? 'conta' : 'contas'}`} />
      </div>
    </section>
    <section className="dashboard-grid">
      <div className="panel projection-panel">
        <div className="panel-heading"><div><span className="eyebrow">Próximos 6 meses</span><h2>Saldo projetado</h2></div><button className="text-button" onClick={() => openPage('forecast')}>Ver previsão <ArrowRight size={14} /></button></div>
        <div className="chart-wrap projection-chart"><Suspense fallback={<div className="chart-loader"><i /></div>}><ProjectionChart data={projection} /></Suspense></div>
      </div>
      <div className="panel category-panel">
        <div className="panel-heading"><div><span className="eyebrow">{monthLabel(month)}</span><h2>Gastos por categoria</h2></div><button className="icon-button" title="Gerenciar categorias" onClick={() => openModal('categories')}><Settings2 size={17} /></button></div>
        {expensesByCategory.length ? <><div className="donut-wrap"><Suspense fallback={<div className="chart-loader"><i /></div>}><CategoryChart data={expensesByCategory} /></Suspense><div className="donut-center"><span>total</span><strong>{currency(summary.bills.total)}</strong></div></div><div className="category-legend">{expensesByCategory.map((item) => <div key={item.name}><span><i style={{ background: item.color }} />{item.name}</span><strong>{currency(item.value)}</strong></div>)}</div></> : <EmptyInline title="Sem despesas neste mês" text="As categorias dos seus gastos aparecem aqui." />}
      </div>
    </section>
    <section className="lower-grid">
      <div className="panel commitments-panel">
        <div className="panel-heading"><div><span className="eyebrow">A seguir</span><h2>Próximos compromissos</h2></div><button className="text-button" onClick={() => openPage('month')}>Ver contas <ArrowRight size={14} /></button></div>
        {upcoming.length ? <div className="commitment-list">{upcoming.map((item, index) => <div className="commitment-row" key={`${item.title}-${item.date}-${index}`}><div className={`commitment-icon ${item.kind === 'Receita' ? 'commit-income' : item.kind === 'Parcela' ? 'commit-installment' : ''}`}>{item.kind === 'Receita' ? <ArrowDownLeft size={16} /> : item.kind === 'Parcela' ? <CreditCard size={16} /> : <ArrowUpRight size={16} />}</div><div className="commitment-meta"><strong>{item.title}</strong><small>{item.kind} · {formatDate(item.date)}{item.overdue && <em className="overdue-tag">atrasado</em>}</small></div><strong className={item.kind === 'Receita' ? 'amount-income' : ''}>{item.kind === 'Receita' ? '+' : '−'} {currency(item.amount)}</strong></div>)}</div> : <EmptyInline title="Tudo em dia por aqui" text="Seus próximos compromissos aparecerão aqui." />}
      </div>
      <div className="panel quick-panel">
        <span className="eyebrow">Atalhos</span><h2>O que você quer registrar?</h2>
        <div className="quick-actions">
          <button className="quick-action" onClick={() => openModal('purchase')}><span className="quick-icon quick-purple"><ShoppingBag size={17} /></span><span><strong>Nova compra</strong><small>Parcelas geradas automaticamente</small></span><ArrowRight size={15} /></button>
          <button className="quick-action" onClick={() => openModal('transaction')}><span className="quick-icon quick-green"><Plus size={17} /></span><span><strong>Receita ou despesa</strong><small>Avulsa ou recorrente</small></span><ArrowRight size={15} /></button>
          <button className="quick-action" onClick={() => openPage('month')}><span className="quick-icon quick-blue"><CreditCard size={17} /></span><span><strong>Contas do mês</strong><small>{summary.bills.openCount} a pagar</small></span><ArrowRight size={15} /></button>
        </div>
      </div>
    </section>
  </>
}

function StatTile({ label, value, icon: Icon, tone, badge }: { label: string; value: string; icon: LucideIcon; tone: 'green' | 'red' | 'blue'; badge?: string }) {
  return <article className="stat-tile"><div className="stat-top"><span className={`stat-icon tone-${tone}`}><Icon size={17} strokeWidth={2} /></span>{badge && <span className="mini-badge">{badge}</span>}</div><span className="stat-label">{label}</span><strong className="stat-value">{value}</strong></article>
}

function PurchasesPage({ data, busy, onToggle, finishedCount, openHistory, openCreate, onEdit, onDelete }: { busy: boolean; onToggle: (item: Installment) => void; data: WorkspaceData; finishedCount: number; openHistory: () => void; openCreate: () => void; onEdit: (purchase: Purchase) => void; onDelete: (id: string) => void }) {
  const [search, setSearch] = useState('')
  const [confirmId, setConfirmId] = useState('')
  const [expanded, setExpanded] = useState<string[]>([])
  const filtered = data.purchases.filter((item) => item.name.toLowerCase().includes(search.toLowerCase()) || item.items?.some((product) => product.name.toLowerCase().includes(search.toLowerCase())))
  const pendingByPurchase = new Map<string, Installment[]>()
  data.installments.forEach((item) => pendingByPurchase.set(item.purchase_id, [...(pendingByPurchase.get(item.purchase_id) ?? []), item]))
  return <><section className="page-heading"><div><span className="eyebrow">COMPRAS PARCELADAS</span><h1>Compras</h1><p>Cadastre uma vez. O Finly organiza cada parcela por mês.</p></div><div className="heading-actions">{finishedCount > 0 && <button className="button button-outline" onClick={openHistory}><History size={16} /> Histórico ({finishedCount})</button>}<button className="button button-primary desktop-only" onClick={openCreate}><Plus size={17} /> Nova compra</button></div></section><div className="summary-strip"><div><span className="summary-icon"><ShoppingBag size={17} /></span><span><small>Compras em andamento</small><strong>{data.purchases.length}</strong></span></div><div><span className="summary-icon summary-blue"><CreditCard size={17} /></span><span><small>Parcelas em aberto</small><strong>{data.installments.filter((item) => item.status === 'pending').length}</strong></span></div><div><span className="summary-icon summary-green"><Wallet size={17} /></span><span><small>Saldo total a pagar</small><strong>{currency(data.installments.filter((item) => item.status === 'pending').reduce((sum, item) => sum + Number(item.amount), 0))}</strong></span></div></div><div className="panel list-panel"><div className="list-toolbar"><div><h2>Suas compras</h2><span>{filtered.length} {filtered.length === 1 ? 'compra' : 'compras'}</span></div><label className="search-box"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar produto..." /></label></div>{filtered.length ? <div className="purchase-grid">{filtered.map((purchase) => { const parts = pendingByPurchase.get(purchase.id) ?? []; const paid = parts.filter((part) => part.status === 'paid').length; const category = data.categories.find((item) => item.id === purchase.category_id); const progress = purchase.installments_count ? Math.round((paid / purchase.installments_count) * 100) : 0; const productNames = purchase.items?.map((item) => item.name.trim()).filter(Boolean) ?? []; const cardTitle = productNames.length ? `${productNames.slice(0, 3).join(' · ')}${productNames.length > 3 ? ' +' : ''}` : purchase.name; return <article className="purchase-card" key={purchase.id}><div className="purchase-card-top"><div className="purchase-product-icon"><ShoppingBag size={20} /></div><div className="purchase-card-actions"><button className="text-button" onClick={() => onEdit(purchase)}>Editar</button><button className="icon-button icon-danger" aria-label={`Excluir compra ${purchase.name}`} title="Excluir compra" onClick={() => setConfirmId(purchase.id)}><Trash2 size={16} /></button></div></div><div className="purchase-title-row"><h3>{cardTitle}</h3><span className="category-chip"><i style={{ background: category?.color ?? '#8491a4' }} />{category?.name ?? 'Sem categoria'}</span></div><div className="purchase-total"><strong>{currency(Number(purchase.total_amount))}</strong><span>valor total</span></div><div className="purchase-details"><span>{purchase.installments_count}x de <strong>{currency(Number(purchase.installment_amount))}</strong></span><span>{paid}/{purchase.installments_count} pagas</span></div><div className="progress-track"><span style={{ width: `${progress}%` }} /></div><div className="purchase-foot"><span>1ª parcela em {formatDate(purchase.first_due_date)}</span><span>{parts.filter((p) => p.status === 'pending').length} abertas</span></div><button className="button button-outline purchase-toggle" aria-expanded={expanded.includes(purchase.id)} onClick={() => setExpanded((ids) => ids.includes(purchase.id) ? ids.filter((id) => id !== purchase.id) : [...ids, purchase.id])}>{expanded.includes(purchase.id) ? 'Ocultar parcelas' : 'Ver parcelas'}<ChevronDown size={15} className={expanded.includes(purchase.id) ? 'chevron-open' : ''} /></button>{expanded.includes(purchase.id) && <div className="purchase-schedule">{[...parts].sort((a, b) => a.installment_number - b.installment_number).map((part) => { const entry = entryFromInstallment(part); return <EntryRow key={entry.key} entry={{ ...entry, title: `Parcela ${part.installment_number}/${part.total_installments}`, detail: '' }} busy={busy} onToggle={() => onToggle(part)} /> })}</div>}</article> })}</div> : <EmptyState icon={ShoppingBag} title={search ? 'Nenhuma compra encontrada' : 'Sua lista começa aqui'} text={search ? 'Tente outro nome de produto.' : 'Cadastre sua primeira compra e veja as parcelas se organizarem automaticamente.'} action={!search ? <button className="button button-primary" onClick={openCreate}><Plus size={16} /> Nova compra</button> : undefined} />}</div>{confirmId && <ConfirmDialog title="Excluir esta compra?" text="A compra e todas as parcelas vinculadas serão removidas definitivamente." confirmLabel="Excluir compra" onCancel={() => setConfirmId('')} onConfirm={() => { onDelete(confirmId); setConfirmId('') }} />}</>
}

const formatTimestamp = (value: string | null) => value ? new Intl.DateTimeFormat('pt-BR').format(new Date(value)) : '—'

function HistoryPage({ data, schedule, finishedIds, busy, onReopen, onDelete }: { data: WorkspaceData; schedule: Map<string, Installment[]>; finishedIds: Set<string>; busy: boolean; onReopen: (item: Installment) => void; onDelete: (ids: string[]) => void }) {
  const [search, setSearch] = useState('')
  const [year, setYear] = useState('all')
  const [category, setCategory] = useState('all')
  const [expanded, setExpanded] = useState<string[]>([])
  const [confirm, setConfirm] = useState<{ ids: string[]; title: string; text: string; label: string } | null>(null)

  const rows = useMemo(() => data.purchases.filter((purchase) => finishedIds.has(purchase.id)).map((purchase) => {
    const parts = [...(schedule.get(purchase.id) ?? [])].sort((a, b) => a.installment_number - b.installment_number)
    const finishedAt = parts.reduce<string | null>((latest, part) => part.paid_at && (!latest || part.paid_at > latest) ? part.paid_at : latest, null)
    const lastDue = parts[parts.length - 1]?.due_date ?? purchase.first_due_date
    const finishedKey = finishedAt ?? `${lastDue}T12:00:00`
    return { purchase, parts, finishedAt, finishedKey, paidTotal: parts.reduce((sum, part) => sum + Number(part.amount), 0), category: data.categories.find((item) => item.id === purchase.category_id) }
  }).sort((a, b) => b.finishedKey.localeCompare(a.finishedKey)), [data.purchases, data.categories, finishedIds, schedule])

  const years = [...new Set(rows.map((row) => row.finishedKey.slice(0, 4)))].sort().reverse()
  const term = search.trim().toLowerCase()
  const filtered = rows.filter((row) => (year === 'all' || row.finishedKey.startsWith(year))
    && (category === 'all' || row.purchase.category_id === category)
    && (!term || row.purchase.name.toLowerCase().includes(term) || row.purchase.items?.some((item) => item.name.toLowerCase().includes(term))))
  const totalPaid = filtered.reduce((sum, row) => sum + row.paidTotal, 0)
  const totalParts = filtered.reduce((sum, row) => sum + row.parts.length, 0)
  const isFiltered = Boolean(term) || year !== 'all' || category !== 'all'
  const toggle = (id: string) => setExpanded((ids) => ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id])

  return <>
    <section className="page-heading"><div><span className="eyebrow">COMPRAS FINALIZADAS</span><h1>Histórico</h1><p>Tudo o que você já terminou de pagar, com cada parcela registrada.</p></div>{filtered.length > 0 && <button className="button button-danger-outline" disabled={busy} onClick={() => setConfirm({ ids: filtered.map((row) => row.purchase.id), title: isFiltered ? `Excluir ${filtered.length} ${filtered.length === 1 ? 'compra exibida' : 'compras exibidas'}?` : 'Limpar todo o histórico?', text: `${filtered.length} ${filtered.length === 1 ? 'compra' : 'compras'} e ${totalParts} ${totalParts === 1 ? 'parcela' : 'parcelas'} serão apagadas permanentemente do banco. Essa ação não pode ser desfeita e não altera seu saldo atual.`, label: isFiltered ? 'Excluir exibidas' : 'Limpar histórico' })}><Trash2 size={15} /> {isFiltered ? 'Excluir exibidas' : 'Limpar histórico'}</button>}</section>
    <div className="summary-strip"><div><span className="summary-icon summary-green"><CheckCircle2 size={17} /></span><span><small>Compras finalizadas</small><strong>{filtered.length}</strong></span></div><div><span className="summary-icon"><Wallet size={17} /></span><span><small>Total já pago</small><strong>{currency(totalPaid)}</strong></span></div><div><span className="summary-icon summary-blue"><CreditCard size={17} /></span><span><small>Parcelas quitadas</small><strong>{totalParts}</strong></span></div></div>
    <div className="panel list-panel">
      <div className="list-toolbar"><div><h2>Compras quitadas</h2><span>{filtered.length} de {rows.length}</span></div><div className="filters"><label className="search-box"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar produto..." /></label><label className="select-filter"><select value={year} onChange={(event) => setYear(event.target.value)} aria-label="Ano de finalização"><option value="all">Todos os anos</option>{years.map((item) => <option key={item} value={item}>{item}</option>)}</select><ChevronDown size={14} /></label><label className="select-filter"><select value={category} onChange={(event) => setCategory(event.target.value)} aria-label="Categoria"><option value="all">Todas as categorias</option>{data.categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select><ChevronDown size={14} /></label></div></div>
      {filtered.length ? <div className="history-list">{filtered.map(({ purchase, parts, finishedAt, paidTotal, category: categoryItem }) => {
        const open = expanded.includes(purchase.id)
        const products = purchase.items?.filter((item) => item.name?.trim()) ?? []
        return <article className={`history-card ${open ? 'history-open' : ''}`} key={purchase.id}>
          <div className="history-main">
            <span className="history-icon"><CheckCircle2 size={19} /></span>
            <div className="history-title"><h3>{purchase.name}</h3><div className="history-meta"><span className="category-chip"><i style={{ background: categoryItem?.color ?? '#8491a4' }} />{categoryItem?.name ?? 'Sem categoria'}</span><span>{parts.length}x de {currency(Number(purchase.installment_amount))}</span><span>Finalizada em {finishedAt ? formatTimestamp(finishedAt) : formatDate(parts[parts.length - 1]?.due_date ?? purchase.first_due_date)}</span></div></div>
            <div className="history-amount"><strong>{currency(paidTotal)}</strong><small>pago no total</small></div>
            <div className="history-actions"><button className="button button-outline" onClick={() => toggle(purchase.id)} aria-expanded={open}>{open ? 'Ocultar' : 'Ver parcelas'}<ChevronDown size={14} className={open ? 'chevron-open' : ''} /></button><button className="icon-button icon-danger" disabled={busy} title="Excluir definitivamente" aria-label={`Excluir ${purchase.name} definitivamente`} onClick={() => setConfirm({ ids: [purchase.id], title: 'Excluir definitivamente?', text: `"${purchase.name}" e ${parts.length === 1 ? 'sua parcela' : `suas ${parts.length} parcelas`} serão apagadas permanentemente. Essa ação não pode ser desfeita e não altera seu saldo atual.`, label: 'Excluir para sempre' })}><Trash2 size={16} /></button></div>
          </div>
          {open && <div className="history-details">
            <div className="history-facts"><div><small>Primeira parcela</small><strong>{formatDate(purchase.first_due_date)}</strong></div><div><small>Última parcela</small><strong>{formatDate(parts[parts.length - 1]?.due_date ?? purchase.first_due_date)}</strong></div><div><small>Valor da compra</small><strong>{currency(Number(purchase.total_amount))}</strong></div></div>
            {products.length > 0 && <div className="history-products"><span className="eyebrow">PRODUTOS</span>{products.map((item, index) => <div key={`${item.name}-${index}`}><span>{item.name}</span><strong>{currency(Number(item.amount))}</strong></div>)}</div>}
            {purchase.notes && <p className="history-notes">{purchase.notes}</p>}
            <div className="table-scroll"><table className="data-table history-table"><thead><tr><th>PARCELA</th><th>VENCIMENTO</th><th>PAGA EM</th><th>VALOR</th><th /></tr></thead><tbody>{parts.map((part) => <tr key={part.id}><td><span className="installment-fraction">{part.installment_number}<i>/</i>{part.total_installments}</span></td><td>{formatDate(part.due_date)}</td><td><span className="status-badge status-paid"><i />{formatTimestamp(part.paid_at)}</span></td><td className="money-cell">{currency(Number(part.amount))}</td><td className="history-row-action"><button className="text-button" disabled={busy} title="Reabrir esta parcela e devolver a compra para a lista ativa" onClick={() => onReopen(part)}><RotateCcw size={13} /> Reabrir</button></td></tr>)}</tbody></table></div>
          </div>}
        </article>
      })}</div> : <EmptyState icon={History} title={rows.length ? 'Nada encontrado' : 'Seu histórico está vazio'} text={rows.length ? 'Ajuste a busca ou os filtros para ver outras compras.' : 'Quando você pagar a última parcela de uma compra, ela aparece aqui com todos os detalhes.'} />}
    </div>
    {confirm && <ConfirmDialog title={confirm.title} text={confirm.text} confirmLabel={confirm.label} onCancel={() => setConfirm(null)} onConfirm={() => { onDelete(confirm.ids); setExpanded([]); setConfirm(null) }} />}
  </>
}

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (value: T) => void; label: string }) {
  return <div className="segmented" role="tablist" aria-label={label}>{options.map(([id, text]) => <button key={id} role="tab" aria-selected={value === id} className={value === id ? 'segmented-active' : ''} onClick={() => onChange(id)}>{text}</button>)}</div>
}

function EntryRow({ entry, busy, onToggle, onOpen }: { entry: MonthEntry; busy: boolean; onToggle: () => void; onOpen?: () => void }) {
  const verb = entry.kind === 'income' ? 'recebido' : 'pago'
  const content = <><span className="m-row-main"><strong>{entry.title}</strong><small className={entry.overdue ? 'm-overdue' : ''}>{entry.overdue ? 'Venceu ' : ''}{shortDate(entry.date)}{entry.detail && ` · ${entry.detail}`}{entry.occurrence?.recurring && <Repeat size={12} aria-label="Recorrente" />}</small></span><strong className={`m-row-amount ${entry.kind === 'income' ? 'amount-income' : ''}`}>{entry.kind === 'income' ? '+ ' : ''}{currency(entry.amount)}</strong></>
  return <div className={`m-row ${entry.paid ? 'm-row-done' : ''}`}><button className={`act-check ${entry.paid ? 'act-checked' : ''}`} disabled={busy} onClick={onToggle} title={entry.paid ? 'Desfazer' : `Marcar como ${verb}`} aria-label={entry.paid ? `Desfazer ${entry.title}` : `Marcar ${entry.title} como ${verb}`}>{entry.paid && <Check size={14} strokeWidth={3} />}</button>{onOpen ? <button className="m-row-open" aria-haspopup="dialog" onClick={onOpen}>{content}</button> : content}</div>
}

/** Tudo o que vence no mês em um só lugar: parcelas, despesas e receitas. */
function MonthPage({ data, payments, month, setMonth, busy, openPurchases, onToggleInstallment, onToggleOccurrence, onMarkSelected, onEdit, onDelete, onEndSeries }: { data: WorkspaceData; payments: PaymentIndex; month: Date; setMonth: (date: Date) => void; busy: boolean; openPurchases: () => void; onToggleInstallment: (item: Installment) => void; onToggleOccurrence: (item: Occurrence) => void; onMarkSelected: (ids: string[]) => void; onEdit: (tx: Transaction) => void; onDelete: (tx: Transaction) => void; onEndSeries: (tx: Transaction, date: string) => void }) {
  const [kind, setKind] = useState<'all' | MonthEntry['kind']>('all')
  const [searching, setSearching] = useState(false)
  const [search, setSearch] = useState('')
  const [detail, setDetail] = useState<MonthEntry | null>(null)
  const [removing, setRemoving] = useState<Occurrence | null>(null)
  const [selecting, setSelecting] = useState(false)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const summary = monthSummary(data.transactions, data.installments, month, payments)
  const now = new Date()
  const currentMonth = new Date(now.getFullYear(), now.getMonth(), 1, 12)
  const isCurrent = monthKey(month) === monthKey(currentMonth)
  const term = search.trim().toLowerCase()
  const oneOff = data.transactions.filter((tx) => !tx.recurring)
  const everyMonth = (transactions: Transaction[]) => transactions.map((tx) => entryFromOccurrence({ key: tx.id, tx, date: tx.transaction_date, amount: Number(tx.amount), type: tx.type, status: tx.status, recurring: false, isFirst: true }))

  // Atrasados de outros meses aparecem à parte e não entram nos totais do mês.
  const late = isCurrent ? [...data.installments.map(entryFromInstallment), ...everyMonth(oneOff)].filter((item) => !item.paid && item.kind !== 'income' && monthKey(item.date) < monthKey(currentMonth)).sort((a, b) => a.date.localeCompare(b.date)) : []
  // A busca vale para todos os meses; recorrentes entram do início até o fim do mês que vem.
  const firstDate = data.transactions.reduce((first, tx) => tx.transaction_date < first ? tx.transaction_date : first, todayKey())
  const results = term ? [...data.installments.map(entryFromInstallment), ...everyMonth(oneOff), ...occurrencesBetween(data.transactions.filter((tx) => tx.recurring), payments, new Date(`${firstDate}T12:00:00`), new Date(now.getFullYear(), now.getMonth() + 2, 0, 12)).map(entryFromOccurrence)].filter((item) => item.title.toLowerCase().includes(term) || item.detail.toLowerCase().includes(term)).sort((a, b) => b.date.localeCompare(a.date)) : []

  const matches = (item: MonthEntry) => kind === 'all' || item.kind === kind
  const visible = summary.entries.filter(matches)
  const toPay = visible.filter((item) => item.kind !== 'income' && !item.paid)
  const toReceive = visible.filter((item) => item.kind === 'income' && !item.paid)
  const paid = visible.filter((item) => item.kind !== 'income' && item.paid)
  const received = visible.filter((item) => item.kind === 'income' && item.paid)
  const selected = toPay.filter((item) => item.installment && selectedIds.includes(item.installment.id))
  const stopSelecting = () => { setSelecting(false); setSelectedIds([]) }
  const changeMonth = (date: Date) => { setMonth(date); stopSelecting() }
  const toggle = (item: MonthEntry) => item.installment ? onToggleInstallment(item.installment) : item.occurrence && onToggleOccurrence(item.occurrence)
  const progress = summary.bills.total > 0 ? (summary.bills.paid / summary.bills.total) * 100 : 0
  const canSelect = kind === 'installment' && toPay.length > 1

  const section = (title: string, rows: MonthEntry[], action?: ReactNode, note?: string) => rows.length > 0 && <section className="m-section" key={title}>
    <header><h2>{title}</h2><span>{action}{currency(sumEntries(rows))}</span></header>{note && <p>{note}</p>}
    <div className="m-list">{rows.map((item) => <EntryRow key={item.key} entry={item} busy={busy} onToggle={() => toggle(item)} onOpen={() => setDetail(item)} />)}</div>
  </section>

  return <div className="m-page month-page">
    <header className="m-heading"><h1>Contas do mês</h1><button className="icon-button" aria-label={searching ? 'Fechar busca' : 'Buscar'} aria-expanded={searching} onClick={() => { setSearch(''); setSearching(!searching); stopSelecting() }}>{searching ? <X size={20} /> : <Search size={20} />}</button></header>
    {searching && <label className="search-box month-search"><Search size={16} /><input autoFocus value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar em todos os meses" /></label>}
    {term ? <div className="month-main">{results.length ? <section className="m-section"><header><h2>Resultados em todos os meses</h2><span>{results.length}</span></header><div className="m-list">{results.map((item) => <EntryRow key={item.key} entry={item} busy={busy} onToggle={() => toggle(item)} onOpen={() => setDetail(item)} />)}</div></section> : <EmptyState icon={Search} title="Nada encontrado" text="Tente outro nome ou categoria." />}</div> : <div className="month-layout">
      <div className="month-side">
        <MonthSelector month={month} setMonth={changeMonth} />
        {!isCurrent && <button className="text-button month-back" onClick={() => changeMonth(currentMonth)}>Voltar para o mês atual</button>}
        <section className="m-summary" aria-label="Resumo do mês"><span>Falta pagar</span><strong>{currency(summary.bills.open)}</strong><div className="bar"><span style={{ width: `${progress}%` }} /></div><small>Já pago {currency(summary.bills.paid)} de {currency(summary.bills.total)}</small>
          <dl className="month-breakdown">
            {([['Parcelas', summary.installments, 'falta'], ['Despesas', summary.expenses, 'falta'], ['Receitas', summary.income, 'a receber']] as const).map(([label, totals, word]) => <div key={label}><dt>{label}</dt><dd><b>{currency(totals.total)}</b><small>{totals.count === 0 ? 'nada no mês' : totals.open > 0 ? `${word} ${currency(totals.open)}` : word === 'falta' ? 'tudo pago' : 'tudo recebido'}</small></dd></div>)}
          </dl>
        </section>
      </div>
      <div className="month-main">
        <Segmented label="Mostrar" value={kind} onChange={(value) => { setKind(value); stopSelecting() }} options={[['all', 'Tudo'], ['installment', 'Parcelas'], ['expense', 'Despesas'], ['income', 'Receitas']]} />
        {section('Atrasadas de outros meses', late.filter(matches), undefined, 'Não entram no total deste mês.')}
        {selecting ? <section className="m-section"><header><h2>A pagar</h2><button className="text-button" onClick={stopSelecting}>Cancelar</button></header><div className="m-list">
          <label className="m-row m-row-all"><input type="checkbox" checked={selected.length === toPay.length} onChange={(event) => setSelectedIds(event.target.checked ? toPay.map((item) => item.installment!.id) : [])} /><strong>Selecionar todas</strong></label>
          {toPay.map((item) => <label className="m-row" key={item.key}><input type="checkbox" checked={selectedIds.includes(item.installment!.id)} onChange={(event) => setSelectedIds((ids) => event.target.checked ? [...ids, item.installment!.id] : ids.filter((id) => id !== item.installment!.id))} /><span className="m-row-main"><strong>{item.title}</strong><small>{shortDate(item.date)} · {item.detail}</small></span><strong className="m-row-amount">{currency(item.amount)}</strong></label>)}
        </div></section> : section('A pagar', toPay, canSelect ? <button className="text-button" onClick={() => setSelecting(true)}>Selecionar</button> : undefined)}
        {section('A receber', toReceive)}
        {section('Pagas', paid)}
        {section('Recebidas', received)}
        {selected.length > 0 && <div className="m-paybar"><button className="button button-primary" disabled={busy} onClick={() => { onMarkSelected(selected.map((item) => item.installment!.id)); stopSelecting() }}><Check size={17} /> Pagar {selected.length} · {currency(sumEntries(selected))}</button></div>}
        {!visible.length && !late.filter(matches).length && <EmptyState icon={Receipt} title="Nada por aqui neste mês" text="Troque o mês ou o filtro, ou adicione uma conta nova." />}
      </div>
    </div>}
    {detail && <BottomSheet title={detail.title} onClose={() => setDetail(null)}>
      <div className="m-detail-value"><strong className={detail.kind === 'income' ? 'amount-income' : ''}>{currency(detail.amount)}</strong><span className={`status-badge ${detail.paid ? 'status-paid' : detail.overdue ? 'status-overdue' : 'status-pending'}`}><i />{detail.paid ? detail.kind === 'income' ? 'Recebida' : 'Paga' : detail.overdue ? 'Vencida' : detail.kind === 'income' ? 'A receber' : 'A pagar'}</span></div>
      <dl className="m-detail"><div><dt>{detail.kind === 'income' ? 'Data' : 'Vencimento'}</dt><dd>{formatDate(detail.date)}</dd></div>
        {detail.installment && <div><dt>Parcela</dt><dd>{detail.installment.installment_number} de {detail.installment.total_installments}</dd></div>}
        <div><dt>Categoria</dt><dd>{(detail.installment ? detail.installment.purchase?.category?.name : detail.occurrence?.tx.category?.name) ?? 'Sem categoria'}</dd></div>
        {detail.occurrence?.recurring && <div><dt>Repete</dt><dd>{recurrenceLabel(detail.occurrence.tx)}</dd></div>}
        {(detail.installment?.paid_at || detail.occurrence?.payment) && <div><dt>{detail.kind === 'income' ? 'Marcada como recebida em' : 'Marcada como paga em'}</dt><dd>{formatTimestamp(detail.installment?.paid_at ?? detail.occurrence?.payment?.paid_at ?? null)}</dd></div>}</dl>
      <div className="m-detail-actions"><button className={`button ${detail.paid ? 'button-outline' : 'button-primary'}`} disabled={busy} onClick={() => { toggle(detail); setDetail(null) }}>{detail.paid ? <><RotateCcw size={16} /> Desfazer</> : <><Check size={16} /> Marcar como {detail.kind === 'income' ? 'recebida' : 'paga'}</>}</button>
        {detail.occurrence ? <><button className="button button-outline" onClick={() => { onEdit(detail.occurrence!.tx); setDetail(null) }}><Pencil size={15} /> Editar</button><button className="button button-danger-outline" disabled={busy} onClick={() => { setRemoving(detail.occurrence!); setDetail(null) }}><Trash2 size={15} /> Excluir</button></> : <button className="button button-outline month-wide" onClick={openPurchases}><ShoppingBag size={15} /> Ir para Compras</button>}</div>
    </BottomSheet>}
    {removing && !removing.recurring && <ConfirmDialog title="Excluir lançamento?" text={`"${removing.tx.description}" será removido. Se já estava pago, o saldo atual não é alterado.`} confirmLabel="Excluir" onCancel={() => setRemoving(null)} onConfirm={() => { onDelete(removing.tx); setRemoving(null) }} />}
    {removing && removing.recurring && <div className="confirm-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setRemoving(null)}><div className="confirm-card" role="alertdialog" aria-modal="true" aria-label="Remover lançamento recorrente"><span className="confirm-icon"><Repeat size={19} /></span><h3>Remover conta recorrente</h3><p>"{removing.tx.description}" é cobrado {recurrenceLabel(removing.tx).toLowerCase()}. O que você quer fazer?</p><div className="choice-list">
      {!removing.isFirst && <button className="choice" onClick={() => { onEndSeries(removing.tx, removing.date); setRemoving(null) }}><strong>Parar de cobrar a partir de {monthLabel(new Date(`${removing.date}T12:00:00`))}</strong><small>Os meses anteriores e seus pagamentos continuam registrados.</small></button>}
      <button className="choice choice-danger" onClick={() => { onDelete(removing.tx); setRemoving(null) }}><strong>Excluir a série inteira</strong><small>Remove todos os meses, inclusive o registro dos pagamentos.</small></button>
    </div><div className="modal-actions confirm-actions"><button className="button button-outline" onClick={() => setRemoving(null)}>Cancelar</button></div></div></div>}
  </div>
}

function ForecastPage({ data, payments }: { data: WorkspaceData; payments: PaymentIndex }) {
  const projection = calculateProjection(Number(data.profile.current_balance), data.transactions, data.installments, 12, new Date(), payments)
  return <><section className="page-heading"><div><span className="eyebrow">PLANEJAMENTO PARA FRENTE</span><h1>Previsão financeira</h1><p>Veja como as receitas e despesas previstas afetam seu saldo ao longo do próximo ano.</p></div><span className="panel-pill"><ShieldCheck size={14} /> Baseada nos seus lançamentos</span></section><div className="forecast-note"><Wallet size={18} /><span><strong>Saldo inicial: {currency(Number(data.profile.current_balance))}</strong><small>O cálculo considera lançamentos pendentes e parcelas futuras. Itens pagos já estão refletidos no saldo inicial.</small></span></div><div className="panel list-panel"><div className="list-toolbar"><div><h2>Próximos 12 meses</h2><span>A projeção se atualiza quando você altera uma receita, despesa ou parcela.</span></div></div><div className="table-scroll"><table className="data-table forecast-table"><thead><tr><th>MÊS</th><th>RECEITAS PREVISTAS</th><th>DESPESAS PREVISTAS</th><th>SALDO PROJETADO</th></tr></thead><tbody>{projection.map((item, index) => <tr key={`${item.label}-${index}`}><td className="forecast-month">{item.label}</td><td className="amount-income">+ {currency(item.income)}</td><td className="amount-expense">− {currency(item.expenses)}</td><td className="money-cell">{currency(item.balance)}</td></tr>)}</tbody></table></div></div></>
}

function AssistantPage() {
  const [consent, setConsent] = useState(false)
  const [question, setQuestion] = useState('')
  const [busy, setBusy] = useState(false)
  const [messages, setMessages] = useState<{ role: 'user' | 'assistant'; content: string }[]>([])
  const suggestions = ['Quanto vou gastar no próximo mês?', 'Quanto tenho comprometido em parcelas?', 'Quanto devo ter daqui a três meses?', 'Quais categorias consomem mais?']
  async function ask(event?: FormEvent, prompt?: string) {
    event?.preventDefault()
    const current = (prompt ?? question).trim()
    if (!current || !consent || busy) return
    const history = messages.slice(-8)
    setMessages((items) => [...items, { role: 'user', content: current }])
    setQuestion(''); setBusy(true)
    try {
      if (!supabase) throw new Error('Supabase não está configurado.')
      const { data, error } = await supabase.functions.invoke('finance-assistant', { body: { question: current, history } })
      if (error) {
        let serverMessage = ''
        const response = (error as Error & { context?: Response }).context
        if (response instanceof Response) {
          try { serverMessage = (await response.clone().json())?.error ?? '' } catch { /* usa a mensagem padrão do cliente */ }
        }
        throw new Error(serverMessage || error.message)
      }
      if (data?.error) throw new Error(data.error)
      setMessages((items) => [...items, { role: 'assistant', content: data?.answer || 'Não consegui encontrar dados suficientes para responder.' }])
    } catch (cause) {
      setMessages((items) => [...items, { role: 'assistant', content: cause instanceof Error ? cause.message : 'O assistente está indisponível no momento.' }])
    } finally { setBusy(false) }
  }
  return <><section className="page-heading"><div><span className="eyebrow">RESPOSTAS COM BASE NOS SEUS DADOS</span><h1>Assistente financeiro</h1><p>Pergunte sobre gastos, parcelas e seu saldo futuro.</p></div><span className="panel-pill"><Sparkles size={14} /> Respostas do seu Finly</span></section><div className="assistant-layout"><section className="panel assistant-chat"><div className="assistant-chat-top"><span className="assistant-avatar"><Sparkles size={17} /></span><span><strong>Seu assistente</strong><small>Consulta dados da sua conta quando você perguntar</small></span></div><div className="assistant-messages" aria-live="polite">{messages.length === 0 ? <div className="assistant-welcome"><div className="assistant-welcome-icon"><Sparkles size={21} /></div><h2>O que você quer entender?</h2><p>Posso analisar suas receitas, despesas e parcelas cadastradas.</p><div className="suggestion-list">{suggestions.map((item) => <button key={item} disabled={!consent || busy} onClick={() => void ask(undefined, item)}>{item}<ArrowRight size={14} /></button>)}</div></div> : messages.map((message, index) => <div className={`chat-message ${message.role === 'user' ? 'chat-user' : 'chat-assistant'}`} key={`${message.role}-${index}`}><span className="chat-avatar">{message.role === 'user' ? 'Você' : <Sparkles size={14} />}</span><p>{message.content}</p></div>)}{busy && <div className="chat-message chat-assistant"><span className="chat-avatar"><Sparkles size={14} /></span><p className="thinking-dots"><i /><i /><i /></p></div>}</div><form className="assistant-composer" onSubmit={(event) => void ask(event)}><textarea value={question} onChange={(event) => setQuestion(event.target.value)} placeholder={consent ? 'Pergunte sobre sua vida financeira...' : 'Aceite o aviso de privacidade para começar'} maxLength={1200} disabled={!consent || busy} rows={2} /><button className="button button-primary" disabled={!consent || busy || !question.trim()} aria-label="Enviar pergunta">{busy ? 'Analisando...' : 'Perguntar'}<ArrowRight size={15} /></button></form></section><aside className="assistant-side"><div className="panel privacy-panel"><div className="privacy-icon"><ShieldCheck size={18} /></div><h2>Seus dados, com cuidado</h2><p>A consulta usa sua sessão autenticada e lê somente os registros que suas políticas RLS permitem.</p><label className="consent-row"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} /><span>Concordo em enviar minha pergunta e os dados financeiros necessários à OpenAI para gerar a resposta.</span></label><small className="privacy-note">Os dados consultados podem incluir valores, datas, categorias e descrições dos lançamentos. A chave da OpenAI fica nos secrets do servidor, nunca no navegador.</small></div><div className="assistant-note"><Sparkles size={16} /><span>Se os dados não bastarem para responder, o assistente deve explicar essa limitação.</span></div></aside></div></>
}

function MonthSelector({ month, setMonth, compact = false }: { month: Date; setMonth: (date: Date) => void; compact?: boolean }) {
  return <div className={`month-selector ${compact ? 'month-compact' : ''}`}><button className="icon-button" aria-label="Mês anterior" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1, 12))}><ArrowLeft size={16} /></button><span>{compact ? <CalendarDays size={15} /> : null}<span className="month-name">{monthLabel(month)}</span></span><button className="icon-button" aria-label="Próximo mês" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1, 12))}><ArrowRight size={16} /></button></div>
}

function ModalFrame({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useScrollLock()
  useEffect(() => { const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose(); window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey) }, [onClose])
  return <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><section className="modal-card" role="dialog" aria-modal="true" aria-label={title}><div className="modal-header"><div><span className="eyebrow">FINLY · SEU ESPAÇO</span><h2>{title}</h2></div><button className="icon-button" aria-label="Fechar" onClick={onClose}><X size={19} /></button></div>{children}</section></div>
}

type ItemDraft = { key: number; name: string; amount: string }

/** Aceita "1.234,56", "1234,56", "1234.56" e "R$ 12,90". Retorna NaN quando o texto não é um valor. */
function parseMoney(value: string) {
  const clean = value.replace(/\s|R\$/g, '')
  if (!clean) return 0
  const normalized = clean.includes(',') || /^\d{1,3}(\.\d{3})+$/.test(clean) ? clean.replace(/\./g, '').replace(',', '.') : clean
  return /^\d*\.?\d{0,2}$/.test(normalized) ? Number(normalized) || 0 : Number.NaN
}
const moneyInput = (value: number) => value ? value.toFixed(2).replace('.', ',') : ''

function PurchaseForm({ initial, categories, busy, onSubmit, onCancel }: { initial: Purchase | null; categories: Category[]; busy: boolean; onSubmit: (input: PurchaseInput) => void; onCancel: () => void }) {
  const nextKey = useRef(0)
  const row = (name = '', amount = ''): ItemDraft => ({ key: nextKey.current++, name, amount })
  const [items, setItems] = useState<ItemDraft[]>(() => initial?.items?.length
    ? initial.items.map((item) => row(item.name, moneyInput(Number(item.amount))))
    : initial ? [row(initial.name, moneyInput(Number(initial.total_amount)))] : [row()])
  const [count, setCount] = useState(initial ? String(initial.installments_count) : '1')
  const [date, setDate] = useState(initial?.first_due_date ?? localDate(new Date()))
  const [categoryId, setCategoryId] = useState(initial?.category_id ?? '')
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [error, setError] = useState('')

  const parsed = items.map((item) => ({ ...item, value: parseMoney(item.amount) }))
  const totalCents = parsed.reduce((sum, item) => sum + (Number.isFinite(item.value) ? Math.round(item.value * 100) : 0), 0)
  const installments = Math.min(600, Math.max(1, parseInt(count, 10) || 1))
  const baseCents = Math.floor(totalCents / installments)
  const remainder = totalCents % installments
  const update = (key: number, patch: Partial<ItemDraft>) => { setError(''); setItems((current) => current.map((item) => item.key === key ? { ...item, ...patch } : item)) }

  function submit(event: FormEvent) {
    event.preventDefault()
    const invalid = parsed.findIndex((item) => !item.name.trim() || !Number.isFinite(item.value) || item.value <= 0)
    if (invalid >= 0) { setError(`Confira o produto ${invalid + 1}: informe o nome e um valor maior que zero (ex.: 49,90).`); return }
    if (!date) { setError('Informe a data da primeira parcela.'); return }
    if (totalCents < installments) { setError('O valor total precisa ser de pelo menos R$ 0,01 por parcela.'); return }
    const clean = parsed.map((item) => ({ name: item.name.trim(), amount: Math.round(item.value * 100) / 100 }))
    const name = clean.length > 1 ? `${clean[0].name} + ${clean.length - 1} ${clean.length === 2 ? 'produto' : 'produtos'}` : clean[0].name
    onSubmit({ name: name.slice(0, 160), items: clean, total: totalCents / 100, count: installments, date, categoryId: categoryId || null, notes: notes.trim() || null })
  }

  return <form className="form-stack modal-form" onSubmit={submit} noValidate>
    <div className="purchase-items-heading"><span><strong>Produtos da compra</strong><small>Adicione cada produto e seu valor.</small></span><button type="button" className="button button-outline" onClick={() => setItems((current) => [...current, row()])}><Plus size={15} /> Adicionar produto</button></div>
    {items.map((item, index) => <div className="purchase-item-row" key={item.key}>
      <label>Produto {index + 1}<input value={item.name} onChange={(event) => update(item.key, { name: event.target.value })} placeholder="Ex.: Fone de ouvido" maxLength={160} autoFocus={index === 0 && !initial} /></label>
      <label>Valor<span className="money-input"><span>R$</span><input inputMode="decimal" value={item.amount} onChange={(event) => update(item.key, { amount: event.target.value.replace(/[^\d.,]/g, '') })} onBlur={() => { const value = parseMoney(item.amount); if (Number.isFinite(value)) update(item.key, { amount: moneyInput(value) }) }} placeholder="0,00" aria-invalid={!Number.isFinite(parsed[index].value)} /></span></label>
      {items.length > 1 ? <button type="button" className="icon-button icon-danger" aria-label={`Remover produto ${index + 1}`} title="Remover produto" onClick={() => setItems((current) => current.filter((row) => row.key !== item.key))}><Trash2 size={15} /></button> : <span />}
    </div>)}
    <div className="form-two"><label>Quantidade de parcelas<input type="number" min="1" max="600" value={count} onChange={(event) => { setError(''); setCount(event.target.value) }} onBlur={() => setCount(String(installments))} /></label><div className="purchase-total-field"><small>Total dos produtos</small><strong>{currency(totalCents / 100)}</strong></div></div>
    <div className="installment-preview"><span className="preview-icon"><CreditCard size={17} /></span><span><small>{installments} {installments === 1 ? 'parcela' : 'parcelas'} de</small><strong>{currency((baseCents + (remainder ? 1 : 0)) / 100)}</strong>{remainder > 0 && <small>{remainder === 1 ? 'a 1ª' : `as ${remainder} primeiras`} com +1 centavo para fechar o total</small>}</span><span className="preview-total">Total {currency(totalCents / 100)}</span></div>
    <div className="form-two"><label>Data da primeira parcela<input type="date" value={date} onChange={(event) => { setError(''); setDate(event.target.value) }} /></label><label>Categoria<select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}><option value="">Sem categoria</option>{categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label></div>
    <label>Observação <span className="optional-label">opcional</span><textarea value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Algum detalhe que queira guardar?" rows={2} maxLength={500} /></label>
    {error && <div className="form-error" role="alert">{error}</div>}
    <div className="form-hint"><ShieldCheck size={15} /> O total de todos os produtos será dividido no mesmo plano de parcelas.</div>
    {initial && <div className="form-hint"><CircleHelp size={15} /> Reabra as parcelas já pagas antes de alterar esta compra.</div>}
    <div className="modal-actions"><button type="button" className="button button-outline" onClick={onCancel}>Cancelar</button><button className="button button-primary" disabled={busy}>{busy ? 'Salvando...' : initial ? 'Salvar alterações' : 'Salvar compra'}<ArrowRight size={16} /></button></div>
  </form>
}

function TransactionForm({ userId, kind, initial, categories, busy, onSubmit, onCancel }: { userId: string; kind: TransactionKind; initial: Transaction | null; categories: Category[]; busy: boolean; onSubmit: (input: Omit<Transaction, 'id' | 'category' | 'user_id'>) => void; onCancel: () => void }) {
  const [type, setType] = useState<TransactionKind>(initial?.type ?? kind)
  const [description, setDescription] = useState(initial?.description ?? '')
  const [amount, setAmount] = useState(initial ? moneyInput(Number(initial.amount)) : '')
  const [date, setDate] = useState(initial?.transaction_date ?? localDate(new Date()))
  const [categoryId, setCategoryId] = useState(initial?.category_id ?? '')
  const [recurring, setRecurring] = useState(initial?.recurring ?? false)
  const [interval, setInterval] = useState<Recurrence>(initial?.recurrence_interval ?? 'monthly')
  const [endDate, setEndDate] = useState(initial?.recurrence_end_date ?? '')
  const [error, setError] = useState('')
  const value = parseMoney(amount)
  const preview: Transaction = { id: '', user_id: '', type, description, amount: value || 0, transaction_date: date || localDate(new Date()), category_id: null, status: 'pending', recurring: true, recurrence_interval: interval, recurrence_end_date: null }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!description.trim()) { setError('Informe uma descrição.'); return }
    if (!Number.isFinite(value) || value <= 0) { setError('Informe um valor maior que zero (ex.: 120,00).'); return }
    if (!date) { setError('Informe a data.'); return }
    if (recurring && endDate && endDate < date) { setError('A data final da recorrência precisa ser depois da primeira cobrança.'); return }
    onSubmit({ type, description: description.trim(), amount: Math.round(value * 100) / 100, transaction_date: date, category_id: categoryId || null, status: initial?.status ?? 'pending', recurring, recurrence_interval: recurring ? interval : null, recurrence_end_date: recurring && endDate ? endDate : null })
  }

  return <form className="form-stack modal-form" onSubmit={submit} noValidate>
    <div className={`type-switch ${type === 'income' ? 'switch-income' : ''}`} role="radiogroup" aria-label="Tipo de lançamento">
      <button type="button" role="radio" aria-checked={type === 'expense'} className={type === 'expense' ? 'type-selected' : ''} disabled={Boolean(initial)} onClick={() => setType('expense')}><ArrowUpRight size={15} /> Despesa</button>
      <button type="button" role="radio" aria-checked={type === 'income'} className={type === 'income' ? 'type-selected' : ''} disabled={Boolean(initial)} onClick={() => setType('income')}><ArrowDownLeft size={15} /> Receita</button>
    </div>
    <label>Descrição<input value={description} onChange={(event) => { setError(''); setDescription(event.target.value) }} placeholder={type === 'income' ? 'Ex.: Salário' : 'Ex.: Conta de luz'} maxLength={160} autoFocus /></label>
    <div className="form-two"><label>Valor<span className="money-input"><span>R$</span><input inputMode="decimal" value={amount} onChange={(event) => { setError(''); setAmount(event.target.value.replace(/[^\d.,]/g, '')) }} onBlur={() => { if (Number.isFinite(value)) setAmount(moneyInput(value)) }} placeholder="0,00" aria-invalid={!Number.isFinite(value)} /></span></label><label>{recurring ? 'Primeira cobrança' : 'Data'}<input type="date" value={date} onChange={(event) => { setError(''); setDate(event.target.value) }} /></label></div>
    <label>Categoria<select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}><option value="">Sem categoria</option>{categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <label className="checkbox-row"><input type="checkbox" checked={recurring} onChange={(event) => setRecurring(event.target.checked)} /><span><strong>É uma conta fixa / recorrente</strong><small>Aluguel, assinaturas, salário... aparece automaticamente em todos os meses.</small></span></label>
    {recurring && <>
      <div className="form-two"><label>Frequência<select value={interval} onChange={(event) => setInterval(event.target.value as Recurrence)}><option value="monthly">Todo mês</option><option value="weekly">Toda semana</option><option value="yearly">Todo ano</option></select></label><label>Repetir até <span className="optional-label">opcional</span><input type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} min={date} /></label></div>
      <div className="recurrence-note"><Repeat size={15} /><span><strong>{recurrenceLabel(preview)}</strong>Cada {interval === 'weekly' ? 'semana' : interval === 'yearly' ? 'ano' : 'mês'} é cobrado e marcado como pago separadamente. Meses anteriores não pagos não viram atraso.</span></div>
    </>}
    {error && <div className="form-error" role="alert">{error}</div>}
    <div className="modal-actions"><button type="button" className="button button-outline" onClick={onCancel}>Cancelar</button><button className="button button-primary" disabled={busy || !userId}>{busy ? 'Salvando...' : initial ? 'Salvar alterações' : 'Salvar lançamento'}<ArrowRight size={16} /></button></div>
  </form>
}

function BalanceForm({ current, busy, onSubmit }: { current: number; busy: boolean; onSubmit: (balance: number) => void }) {
  const [value, setValue] = useState(String(current))
  return <form className="form-stack modal-form" onSubmit={(event) => { event.preventDefault(); onSubmit(Number(value)) }}><p className="modal-intro">Informe o dinheiro disponível hoje. O Finly usa esse valor como ponto de partida das projeções.</p><label>Saldo disponível<input type="number" step="0.01" value={value} onChange={(event) => setValue(event.target.value)} required autoFocus /></label><div className="modal-actions"><button type="button" className="button button-outline" onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))}>Cancelar</button><button className="button button-primary" disabled={busy}>{busy ? 'Salvando...' : 'Atualizar saldo'}</button></div></form>
}

function SimulatorForm({ data, payments }: { data: WorkspaceData; payments: PaymentIndex }) {
  const [name, setName] = useState('Nova compra')
  const [amount, setAmount] = useState('')
  const [count, setCount] = useState('1')
  const [date, setDate] = useState(localDate(new Date()))
  const total = Math.max(0, Math.round((parseFloat(amount.replace(',', '.')) || 0) * 100))
  const parts = Math.max(1, Math.min(600, parseInt(count, 10) || 1))
  const base = Math.floor(total / parts)
  const remainder = total % parts
  const due = new Date(`${date}T12:00:00`)
  const simulated: Installment[] = Array.from({ length: parts }, (_, index) => {
    const year = due.getFullYear(); const month = due.getMonth() + index
    const day = Math.min(due.getDate(), new Date(year, month + 1, 0).getDate())
    const occurrence = new Date(year, month, day, 12)
    return { id: `simulation-${index}`, purchase_id: 'simulation', user_id: 'simulation', installment_number: index + 1, total_installments: parts, amount: (base + (index < remainder ? 1 : 0)) / 100, due_date: localDate(occurrence), status: 'pending', paid_at: null, purchase: { name, category_id: null } }
  })
  const before = calculateProjection(Number(data.profile.current_balance), data.transactions, data.installments, 6, new Date(), payments)
  const after = calculateProjection(Number(data.profile.current_balance), data.transactions, [...data.installments, ...simulated], 6, new Date(), payments)
  const perInstallment = total ? (base + (remainder > 0 ? 1 : 0)) / 100 : 0
  return <div className="simulator-form"><div className="form-stack"><label>O que você está pensando em comprar?<input value={name} onChange={(event) => setName(event.target.value)} placeholder="Ex.: Notebook" maxLength={160} /></label><div className="form-two"><label>Valor total<input type="number" min="0.01" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="0,00" /></label><label>Parcelas<input type="number" min="1" max="600" value={count} onChange={(event) => setCount(event.target.value)} /></label></div><label>Primeiro vencimento<input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label></div>{total > 0 && <><div className="simulator-result"><span><small>Valor aproximado por mês</small><strong>{currency(perInstallment)}</strong></span><span>{parts} {parts === 1 ? 'parcela' : 'parcelas'}</span></div><div className="simulator-projection"><div className="simulator-table-heading"><strong>Impacto no saldo projetado</strong><span>Esta simulação não será salva</span></div>{after.map((month, index) => { const amountAfter = month.balance; const amountBefore = before[index]?.balance ?? amountAfter; return <div className="simulator-month" key={`${month.label}-${index}`}><span>{month.label}</span><span>{currency(amountBefore)}</span><strong className={amountAfter < amountBefore ? 'amount-expense' : ''}>{currency(amountAfter)}</strong></div> })}</div><p className="simulator-caption">A compra entra na projeção a partir do primeiro vencimento escolhido e não altera seus dados.</p></>}</div>
}

function CategoriesForm({ userId, categories, busy, setBusy, reload, notify }: { userId: string; categories: Category[]; busy: boolean; setBusy: (value: boolean) => void; reload: () => Promise<void>; notify: (notice: Notice) => void }) {
  const [name, setName] = useState(''); const [color, setColor] = useState('#766be8'); const [editing, setEditing] = useState('')
  async function save(event: FormEvent) {
    event.preventDefault(); setBusy(true)
    try { await saveCategory({ name, color, icon: 'tag' }, userId, editing || undefined); await reload(); setName(''); setEditing(''); notify({ kind: 'success', text: editing ? 'Categoria atualizada.' : 'Categoria criada.' }) }
    catch (error) { notify({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível salvar.' }) }
    finally { setBusy(false) }
  }
  async function remove(id: string) {
    setBusy(true); try { await deleteCategory(id); await reload(); notify({ kind: 'success', text: 'Categoria removida.' }) }
    catch (error) { notify({ kind: 'error', text: error instanceof Error ? error.message : 'Não foi possível remover.' }) }
    finally { setBusy(false) }
  }
  return <div className="category-manager"><p className="modal-intro">Crie categorias que façam sentido para sua rotina. Elas ajudam a entender para onde vai seu dinheiro.</p><form className="category-create" onSubmit={(event) => void save(event)}><label>Nome<input value={name} onChange={(event) => setName(event.target.value)} placeholder="Ex.: Educação" maxLength={60} required /></label><label className="color-label">Cor<input type="color" value={color} onChange={(event) => setColor(event.target.value)} /></label><button className="button button-primary" disabled={busy}><Plus size={16} /> {editing ? 'Salvar' : 'Adicionar'}</button></form><div className="category-list">{categories.map((item) => <div className="category-manager-row" key={item.id}><span className="category-color-dot" style={{ background: item.color }} /><strong>{item.name}</strong><span className="category-manager-actions"><button className="text-button" onClick={() => { setEditing(item.id); setName(item.name); setColor(item.color) }}>Editar</button><button className="text-button danger-text" disabled={busy} onClick={() => void remove(item.id)}>Excluir</button></span></div>)}</div></div>
}

function ConfirmDialog({ title, text, confirmLabel = 'Excluir', onCancel, onConfirm }: { title: string; text: string; confirmLabel?: string; onCancel: () => void; onConfirm: () => void }) {
  useScrollLock()
  useEffect(() => { const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); onCancel() } }; window.addEventListener('keydown', onKey, true); return () => window.removeEventListener('keydown', onKey, true) }, [onCancel])
  return <div className="confirm-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onCancel()}><div className="confirm-card" role="alertdialog" aria-modal="true" aria-label={title}><span className="confirm-icon"><Trash2 size={19} /></span><h3>{title}</h3><p>{text}</p><div className="modal-actions confirm-actions"><button className="button button-outline" onClick={onCancel} autoFocus>Cancelar</button><button className="button button-danger" onClick={onConfirm}>{confirmLabel}</button></div></div></div>
}

function EmptyInline({ title, text }: { title: string; text: string }) { return <div className="empty-inline"><div className="empty-inline-icon"><Sparkles size={17} /></div><strong>{title}</strong><span>{text}</span></div> }
function EmptyState({ icon: Icon, title, text, action }: { icon: LucideIcon; title: string; text: string; action?: ReactNode }) { return <div className="empty-state"><div className="empty-state-icon"><Icon size={22} /></div><h3>{title}</h3><p>{text}</p>{action}</div> }
function LoadingState() { return <div className="loading-state"><div className="loading-spinner" /><span>Carregando seus dados...</span></div> }
