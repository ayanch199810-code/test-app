import OddsTable from './OddsTable'
import type { Runner, Selection } from '../types'
export default function BookmakerTable(p: { runners: Runner[]; onSelect: (s: Selection) => void }) {
  return <OddsTable title="BOOKMAKER (mock data)" minMax="Min =50000, Max = 50000" market="Bookmaker" {...p} />
}
