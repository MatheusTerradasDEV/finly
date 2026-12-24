import { supabase } from '../lib/supabase'
import type { Vehicle, VehicleCharge, VehicleMaintenance } from '../types'

function client() {
  if (!supabase) throw new Error('Conexão com o Supabase não configurada.')
  return supabase
}

export type VehicleInput = Pick<Vehicle, 'kind' | 'name' | 'plate' | 'year' | 'current_km'>
export type MaintenanceInput = Pick<VehicleMaintenance, 'kind' | 'title' | 'service_date' | 'odometer_km' | 'cost' | 'next_km' | 'next_date' | 'notes'>
export type ExpenseOption = 'none' | 'pending' | 'paid'
export type RecurringChargeInput = { charge: VehicleCharge; description: string; amount: number; firstDue: string; until: string }
export type ChargeInput = { charge: VehicleCharge; description: string; total: number; count: number; firstDue: string }

export async function saveVehicle(input: VehicleInput, userId: string, id?: string) {
  const { error } = await (id ? client().from('vehicles').update(input).eq('id', id) : client().from('vehicles').insert({ ...input, user_id: userId }))
  if (error) throw error
}

export async function updateVehicleKm(id: string, km: number) {
  const { error } = await client().from('vehicles').update({ current_km: km }).eq('id', id)
  if (error) throw error
}

export async function deleteVehicle(id: string) {
  const { error } = await client().from('vehicles').delete().eq('id', id)
  if (error) throw error
}

export async function addMaintenance(vehicleId: string, input: MaintenanceInput, expense: ExpenseOption, categoryId: string | null) {
  const { error } = await client().rpc('add_vehicle_maintenance', {
    p_vehicle_id: vehicleId, p_kind: input.kind, p_title: input.title, p_service_date: input.service_date, p_odometer_km: input.odometer_km,
    p_cost: input.cost, p_next_km: input.next_km, p_next_date: input.next_date, p_notes: input.notes, p_expense: expense, p_category_id: categoryId,
  })
  if (error) throw error
}

export async function updateMaintenance(id: string, input: MaintenanceInput) {
  const { error } = await client().from('vehicle_maintenances').update(input).eq('id', id)
  if (error) throw error
}

export async function deleteMaintenance(id: string) {
  const { error } = await client().from('vehicle_maintenances').delete().eq('id', id)
  if (error) throw error
}

/** Cobrança mensal com data para acabar (ex.: seguro). Cada mês é pago separadamente em Contas do mês. */
export async function addRecurringCharge(vehicle: Vehicle, input: RecurringChargeInput, categoryId: string | null) {
  const { error } = await client().from('transactions').insert({
    user_id: vehicle.user_id, type: 'expense', description: `${input.description} · ${vehicle.name}`.slice(0, 160), amount: input.amount, transaction_date: input.firstDue, category_id: categoryId, status: 'pending',
    recurring: true, recurrence_interval: 'monthly', recurrence_end_date: input.until, vehicle_id: vehicle.id, vehicle_charge: input.charge,
  })
  if (error) throw error
}

export async function addCharge(vehicleId: string, input: ChargeInput, categoryId: string | null) {
  const { error } = await client().rpc('add_vehicle_charge', {
    p_vehicle_id: vehicleId, p_charge: input.charge, p_description: input.description, p_total: input.total, p_count: input.count, p_first_due: input.firstDue, p_category_id: categoryId,
  })
  if (error) throw error
}
