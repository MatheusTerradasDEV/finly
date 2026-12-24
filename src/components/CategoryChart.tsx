import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts'
import { currency } from '../utils/finance'

interface Slice { name: string; value: number; color: string }

export default function CategoryChart({ data }: { data: Slice[] }) {
  return <ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={data} dataKey="value" nameKey="name" innerRadius="69%" outerRadius="92%" paddingAngle={3} stroke="none" cornerRadius={4}>{data.map((item, index) => <Cell key={`${item.name}-${index}`} fill={item.color} />)}</Pie><Tooltip formatter={(value) => currency(Number(value))} contentStyle={{ borderRadius: 12, border: '1px solid #e6e6e0' }} /></PieChart></ResponsiveContainer>
}
