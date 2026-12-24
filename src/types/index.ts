export type TransactionKind = 'income' | 'expense'
export type Status = 'pending' | 'paid'
export type Recurrence = 'weekly' | 'monthly' | 'yearly'

export interface Profile {
  id: string
  display_name: string | null
  current_balance: number
}

export interface Category {
  id: string
  user_id: string
  name: string
  icon: string
  color: string
}

export interface Transaction {
  id: string
  user_id: string
  type: TransactionKind
  description: string
  amount: number
  transaction_date: string
  category_id: string | null
  status: Status
  recurring: boolean
  recurrence_interval: Recurrence | null
  recurrence_end_date: string | null
  updated_at?: string
  vehicle_id?: string | null
  vehicle_charge?: VehicleCharge | 'maintenance' | null
  category?: Category | null
}

export interface Installment {
  id: string
  purchase_id: string
  user_id: string
  installment_number: number
  total_installments: number
  amount: number
  due_date: string
  status: Status
  paid_at: string | null
  purchase: { name: string; category_id: string | null; category?: Category | null } | null
}

export interface Purchase {
  id: string
  name: string
  total_amount: number
  installments_count: number
  installment_amount: number
  first_due_date: string
  category_id: string | null
  notes: string | null
  items?: PurchaseItem[]
}

export interface PurchaseItem {
  name: string
  amount: number
}

/** Pagamento de uma ocorrência (um mês) de um lançamento recorrente. */
export interface TransactionPayment {
  id: string
  transaction_id: string
  occurrence_date: string
  amount: number
  paid_at: string
}

export interface WorkspaceData {
  profile: Profile
  categories: Category[]
  transactions: Transaction[]
  installments: Installment[]
  purchases: Purchase[]
  payments: TransactionPayment[]
  /** false enquanto a migration de pagamentos mensais não foi aplicada. */
  paymentsAvailable: boolean
  vehicles: Vehicle[]
  /** Mais recentes primeiro. */
  maintenances: VehicleMaintenance[]
  /** false enquanto a migration de veículos não foi aplicada. */
  vehiclesAvailable: boolean
}

export type VehicleKind = 'motorcycle' | 'car'
export type VehicleCharge = 'ipva' | 'licensing' | 'fine' | 'insurance' | 'other'
export type MaintenanceKind = 'oil' | 'filter' | 'tires' | 'brakes' | 'chain' | 'battery' | 'review' | 'other'

export interface Vehicle {
  id: string
  user_id: string
  kind: VehicleKind
  name: string
  plate: string | null
  renavam: string | null
  year: number | null
  current_km: number
}

export interface VehicleMaintenance {
  id: string
  vehicle_id: string
  transaction_id: string | null
  kind: MaintenanceKind
  title: string
  service_date: string
  odometer_km: number
  cost: number | null
  next_km: number | null
  next_date: string | null
  notes: string | null
}
