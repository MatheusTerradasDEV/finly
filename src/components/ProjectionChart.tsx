import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { currency } from '../utils/finance'

interface Point { date: Date; label: string; income: number; expenses: number; balance: number }

export default function ProjectionChart({ data }: { data: Point[] }) {
  return <ResponsiveContainer width="100%" height="100%"><AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}><defs><linearGradient id="balanceFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#14161a" stopOpacity={0.14} /><stop offset="90%" stopColor="#14161a" stopOpacity={0} /></linearGradient></defs><CartesianGrid vertical={false} stroke="#ecece6" /><XAxis dataKey="label" tickFormatter={(label) => label.split(' ')[0].slice(0, 3)} axisLine={false} tickLine={false} tick={{ fill: '#80848b', fontSize: 11 }} dy={10} /><YAxis hide domain={['auto', 'auto']} /><Tooltip formatter={(value) => currency(Number(value))} labelStyle={{ color: '#14161a', fontWeight: 700 }} contentStyle={{ borderRadius: 12, border: '1px solid #e6e6e0', boxShadow: '0 12px 35px #292c3d18' }} /><Area type="monotone" dataKey="balance" name="Saldo" stroke="#14161a" strokeWidth={2.5} fill="url(#balanceFill)" activeDot={{ r: 5, fill: '#c6f36b', stroke: '#14161a', strokeWidth: 3 }} /></AreaChart></ResponsiveContainer>
}
