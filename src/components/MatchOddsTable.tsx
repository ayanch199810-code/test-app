import OddsTable from './OddsTable'
import type { Runner, Selection } from '../types'
export default function MatchOddsTable(p: { runners: Runner[]; onSelect: (s: Selection) => void }) {
  return <OddsTable title="MATCH ODDS" minMax="Min =100, Max = 10000" market="Match Odds" {...p} />
}
